import { expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPack, type PackOptions } from '../src/pack'
import { capture } from '../src/run'

// Each pack runs npm, and on a busy machine two of them pass the default of five seconds.
setDefaultTimeout(60_000)

const fakeSwift = `#!/bin/sh
echo "$*" >>"$(dirname "$0")/../swift.log"
case "$*" in
  --version) echo "Swift version 6.4.3 (swift-6.4.3-RELEASE)" ;;
  "sdk list") echo swift-6.4.3-RELEASE_wasm ;;
  package*show-dependencies*) cat "$(dirname "$0")/../dependencies.json" ;;
  package*dump-package*) cat "$(dirname "$0")/../manifests/$(basename "$PWD").json" ;;
  package*) exit 0 ;;
  *) exit 1 ;;
esac
`

const fixture = async () => JSON.parse(await readFile(join(import.meta.dir, 'fixtures/calc.BridgeJS.json'), 'utf8'))

// What WebAssembly does to an integer argument, without a build.
const instantiate = `export async function instantiate() {
  return { exports: { addInt: (a, b) => ((a | 0) + (b | 0)) | 0, JSCounter: class { get step() {} set step(value) {} } } }
}
`

interface Packed extends Awaited<ReturnType<typeof runPack>> {
  printed: string[]
  load: () => Promise<Record<string, any>>
  read: (path: string) => Promise<string>
  swift: string[]
}

interface Fixture {
  skeleton?: unknown
  graph?: string
  bridge?: boolean
  module?: string | Buffer
  license?: string
  readme?: string
  config?: object
  swiftpm?: unknown
  /** What `show-dependencies` lists beside JavaScriptKit. Each gets a directory with a LICENSE that holds its name. */
  dependencies?: PackageNode[]
  /** What `dump-package` prints in the directory of each name. Where there is none, the command fails. */
  manifests?: Record<string, unknown>
}

interface PackageNode {
  name: string
  dependencies?: PackageNode[]
}

async function packed(options: Partial<PackOptions> & Fixture, body: (result: Packed) => Promise<void>): Promise<void> {
  const { skeleton, graph, bridge = true, module = 'wasm '.repeat(100), license, readme, config, swiftpm, dependencies = [], manifests = {}, ...packOptions } = options
  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-pack-run-'))
  const { PATH, JAVASCRIPTKIT_WASM_OPT_EXEC } = process.env
  const log = console.log
  const printed: string[] = []
  try {
    const packageDir = join(root, 'package')
    const output = join(packageDir, '.build/wasm/plugins/PackageToJS/outputs/Package')
    await mkdir(join(output, 'platforms'), { recursive: true })
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'bin/swift'), fakeSwift)
    await chmod(join(root, 'bin/swift'), 0o755)
    await writeFile(join(packageDir, 'swiftstitch.json'), JSON.stringify({ name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' }, swiftpm, ...config }))
    await mkdir(join(packageDir, 'Sources/Calc'), { recursive: true })
    await writeFile(join(packageDir, 'Sources/Calc/Calc.swift'), 'let secret = 1')
    await writeFile(join(packageDir, 'Package.swift'), '')
    await writeFile(join(output, 'package.json'), JSON.stringify({ exports: { './wasm': './CalcWasm.wasm' } }))
    await writeFile(join(output, 'CalcWasm.wasm'), module)
    await writeFile(join(output, 'instantiate.js'), instantiate)
    await writeFile(join(output, 'platforms/node.js'), 'export async function defaultNodeSetup() {}')
    if (bridge) await writeFile(join(output, 'bridge-js.js'), '')
    await writeFile(join(packageDir, 'BridgeJS.json'), JSON.stringify(skeleton ?? (await fixture())))
    await writeFile(join(output, '../minimake.json'), graph ?? JSON.stringify([{ inputs: [join(packageDir, 'BridgeJS.json')] }, { inputs: [] }]))
    await mkdir(join(root, 'javascriptkit'))
    await writeFile(join(root, 'javascriptkit/LICENSE'), 'MIT License, JavaScriptKit')
    const javascriptkit = { identity: 'javascriptkit', name: 'JavaScriptKit', url: 'https://example.com/jsk.git', version: '0.65.0', path: join(root, 'javascriptkit'), dependencies: [] }
    const listed = async ({ name, dependencies = [] }: PackageNode): Promise<object> => {
      const path = join(root, name.toLowerCase())
      await mkdir(path, { recursive: true })
      await writeFile(join(path, 'LICENSE'), `the license of ${name}`)
      return { identity: name.toLowerCase(), name, url: path, version: '1.0.0', path, dependencies: await Promise.all(dependencies.map(listed)) }
    }
    await writeFile(join(root, 'dependencies.json'), JSON.stringify({ dependencies: [javascriptkit, ...(await Promise.all(dependencies.map(listed)))] }))
    await mkdir(join(root, 'manifests'))
    for (const [name, manifest] of Object.entries(manifests)) await writeFile(join(root, `manifests/${name}.json`), JSON.stringify(manifest))
    if (license !== undefined) await writeFile(join(packageDir, 'LICENSE'), license)
    if (readme !== undefined) await writeFile(join(packageDir, 'README.md'), readme)
    process.env.PATH = `${join(root, 'bin')}:${PATH}`
    delete process.env.JAVASCRIPTKIT_WASM_OPT_EXEC
    console.log = (...args: unknown[]) => void printed.push(args.join(' '))
    const result = await runPack({ packageDir, outDir: join(root, 'out'), experimental: false, ...packOptions })
    const load = async () => {
      await capture(['tar', '-xzf', result.tarball], { cwd: root })
      return (await (await import(join(root, 'package/node.js'))).init()).exports
    }
    const read = (path: string) => capture(['tar', '-xzOf', result.tarball, `package/${path}`], { cwd: root })
    const swift = (await readFile(join(root, 'swift.log'), 'utf8')).trim().split('\n')
    await body({ ...result, printed, load, read, swift })
  } finally {
    console.log = log
    process.env.PATH = PATH
    if (JAVASCRIPTKIT_WASM_OPT_EXEC !== undefined) process.env.JAVASCRIPTKIT_WASM_OPT_EXEC = JAVASCRIPTKIT_WASM_OPT_EXEC
    await rm(root, { recursive: true, force: true })
  }
}

test('a plain pack does not measure Brotli, and its record has no such field', async () => {
  await packed({}, async ({ record }) => {
    expect(record.targets.wasm.bytes).toBe(500)
    expect('brotli' in record.targets.wasm).toBe(false)
  })
})

test('pack --brotli records the size at quality 11', async () => {
  await packed({ brotli: true }, async ({ record }) => {
    expect(record.targets.wasm.brotli?.quality).toBe(11)
    expect(record.targets.wasm.brotli?.bytes).toBeGreaterThan(0)
  })
})

test('a plain pack makes addInt(4294967297, 0) an error, where WebAssembly alone returns 1', async () => {
  await packed({}, async ({ record, printed, load }) => {
    const exports = await load()
    expect(() => exports.addInt(4294967297, 0)).toThrow(new RangeError('addInt: a is 4294967297, not an integer from -2147483648 to 2147483647'))
    expect(exports.addInt(2, 3)).toBe(5)
    expect(record.targets.wasm.integerChecks).toBe(true)
    expect(printed.join('\n')).not.toContain('integer checks')
  })
  await packed({ graph: '[]' }, async ({ load }) => {
    expect((await load()).addInt(4294967297, 0)).toBe(1)
  })
})

test('pack names a form the checks cannot read once, with the function, and checks the others', async () => {
  const skeleton = await fixture()
  skeleton.exported.functions[2].parameters[0].type = { caseEnum: { _0: 'Language' } }
  await packed({ skeleton }, async ({ record, printed, load }) => {
    const notices = printed.filter(line => line.includes('integer checks'))
    expect(notices).toHaveLength(1)
    expect(notices[0].split('\n').slice(1)).toEqual(['  greet: `name` is an enum'])
    expect(record.targets.wasm.integersUnchecked).toEqual(['greet: `name` is an enum'])
    const exports = await load()
    expect(() => exports.addInt(4294967297, 0)).toThrow(RangeError)
  })
})

test('a module with a bridge whose build lists no facade is not taken for one with nothing to check', async () => {
  await packed({ graph: '[]' }, async ({ record, printed }) => {
    expect(printed.filter(line => line.includes('every export'))).toHaveLength(1)
    expect(record.targets.wasm.integersUnchecked).toHaveLength(1)
  })
  await packed({ graph: '[]', bridge: false }, async ({ record, printed }) => {
    expect(printed.join('\n')).not.toContain('integer checks')
    expect('integersUnchecked' in record.targets.wasm).toBe(false)
  })
})

test('a build whose facades cannot be found still packs, and says nothing is checked', async () => {
  await packed({ graph: '{' }, async ({ record, printed, load }) => {
    expect(printed.filter(line => line.includes('every export'))).toHaveLength(1)
    expect(record.targets.wasm.integerChecks).toBe(false)
    expect((await load()).addInt(2, 3)).toBe(5)
  })
})

const customSection = (name: string, body: string) => [0, name.length + body.length + 1, name.length, ...Buffer.from(name + body)]
const moduleWith = (name: string) => Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...customSection(name, `${homedir()}/A.swift`)])

test('the paths the compiler leaves in the debug sections do not reach the tarball, and the record has the size that ships', async () => {
  await packed({ module: moduleWith('.debug_str') }, async ({ record }) => {
    expect(record.targets.wasm.bytes).toBe(8)
  })
})

test('a home path anywhere else stops pack before there is a tarball', async () => {
  const pack = packed({ module: moduleWith('other') }, async () => {})
  await expect(pack).rejects.toThrow(`wasm/CalcWasm.wasm: ${homedir()}/A.swift`)
})

test("the tarball holds the author's license and JavaScriptKit's, and package.json points at the first", async () => {
  await packed({ license: 'MIT License, the author' }, async ({ printed, read }) => {
    expect(await read('LICENSE')).toBe('MIT License, the author')
    expect(await read('THIRD-PARTY-LICENSES.txt')).toContain('MIT License, JavaScriptKit')
    expect(JSON.parse(await read('package.json')).license).toBe('SEE LICENSE IN LICENSE')
    expect(printed.join('\n')).not.toContain('no license file')
  })
})

test('a package with no license still packs, says so once, and claims none', async () => {
  await packed({}, async ({ printed, read }) => {
    expect(printed.filter(line => line.includes('no license file'))).toHaveLength(1)
    expect('license' in JSON.parse(await read('package.json'))).toBe(false)
    expect(await read('THIRD-PARTY-LICENSES.txt')).toContain('MIT License, JavaScriptKit')
  })
})

test('"private": true in the config is in the packed package.json, so npm publish refuses the tarball', async () => {
  await packed({ config: { private: true } }, async ({ read }) => {
    expect(JSON.parse(await read('package.json')).private).toBe(true)
  })
  await packed({}, async ({ read }) => {
    expect('private' in JSON.parse(await read('package.json'))).toBe(false)
  })
})

test("the author's README is in the tarball, so the npm page shows it", async () => {
  await packed({ readme: '# Calc' }, async ({ read }) => {
    expect(await read('README.md')).toBe('# Calc')
  })
})

test('a README that holds a home path stops pack, as any other file does', async () => {
  await expect(packed({ readme: `cd ${homedir()}/calc` }, async () => {})).rejects.toThrow(`README.md: ${homedir()}/calc`)
})

test('"UNLICENSED" in the config says how the package may be used, so no notice asks for a license file; another name still needs its text', async () => {
  await packed({ config: { license: 'UNLICENSED' } }, async ({ printed, read }) => {
    expect(printed.join('\n')).not.toContain('no license file')
    expect(JSON.parse(await read('package.json')).license).toBe('UNLICENSED')
  })
  await packed({ config: { license: 'MIT' } }, async ({ printed }) => {
    expect(printed.filter(line => line.includes('no license file'))).toHaveLength(1)
  })
})

const manifest = (products: string[], targets: Record<string, [product: string, of: string][]>, dependencies: string[]) => ({
  toolsVersion: { _version: '6.4.0' },
  products: products.map(name => ({ name, targets: [name] })),
  dependencies: dependencies.map(identity => ({ sourceControl: [{ identity }] })),
  targets: Object.entries(targets).map(([name, uses]) => ({ name, dependencies: uses.map(([product, of]) => ({ product: [product, of, null, null] })), pluginUsages: null })),
})

const dependencies = [{ name: 'Big', dependencies: [{ name: 'Unused' }] }]
const big = manifest(['Plain', 'Other'], { Plain: [], Other: [['Unused', 'Unused']] }, ['unused'])
const calc = (product: string) => manifest(['CalcWasm'], { CalcWasm: [[product, 'Big'], ['JavaScriptKit', 'JavaScriptKit']] }, ['big', 'javascriptkit'])

test('the license of a dependency that no target of the packed product reaches is not in the tarball, and pack names what it left out', async () => {
  await packed({ dependencies, manifests: { package: calc('Plain'), big } }, async ({ printed, read, swift }) => {
    const notice = await read('THIRD-PARTY-LICENSES.txt')
    expect(notice).toContain('the license of Big')
    expect(notice).toContain('MIT License, JavaScriptKit')
    expect(notice).not.toContain('Unused')
    expect(printed.filter(line => line.includes('names your dependencies'))).toEqual(['swiftstitch pack: THIRD-PARTY-LICENSES.txt names your dependencies, for everyone to read: Big.'])
    expect(printed.filter(line => line.includes('leaves out'))).toEqual(['swiftstitch pack: THIRD-PARTY-LICENSES.txt leaves out Unused: no target that pack builds depends on it.'])
    const dumps = swift.filter(args => args.endsWith(' dump-package'))
    expect(dumps).toHaveLength(2)
    expect(dumps[0]).toMatch(/ --scratch-path \S+\/package\/\.build\/wasm /)
    expect(dumps[1]).toMatch(/ --scratch-path \S+ /)
    expect(dumps[1]).not.toContain('/package/')
  })
})

test('the license of a dependency stays when a target reaches it, and when a Package.swift on the way cannot be read', async () => {
  const kept = async ({ printed, read }: Packed) => {
    expect(await read('THIRD-PARTY-LICENSES.txt')).toContain('the license of Unused')
    expect(printed.join('\n')).toContain('for everyone to read: Big, Unused.')
    expect(printed.join('\n')).not.toContain('leaves out')
  }
  await packed({ dependencies, manifests: { package: calc('Other'), big } }, kept)
  await packed({ dependencies, manifests: { package: calc('Plain') } }, kept)
  await packed({ dependencies, manifests: { big } }, kept)
})

test("no Swift command of pack uses the package's own .build, where it and the author's native build would each delete what the other compiled", async () => {
  await packed({}, async ({ swift }) => {
    const commands = swift.filter(args => args.startsWith('package '))
    expect(commands.length).toBeGreaterThan(1)
    for (const args of commands) expect(args).toMatch(/ --scratch-path \S+\/package\/\.build\/wasm /)
  })
})

test('pack says whether the Swift source is in the tarball, and it is there only when it says so', async () => {
  const files = async ({ tarball }: Packed) => (await capture(['tar', '-tzf', tarball], { cwd: tmpdir() })).split('\n').filter(path => path.endsWith('.swift'))
  await packed({ swiftpm: { product: 'Calc' } }, async result => {
    expect(result.printed.filter(line => line.includes('your Swift source is not in the package'))).toHaveLength(1)
    expect(await files(result)).toEqual([])
  })
  await packed({ swiftpm: { product: 'Calc', source: true } }, async result => {
    expect(result.printed.filter(line => line.includes('the package holds your Swift source'))).toHaveLength(1)
    expect((await files(result)).sort()).toEqual(['package/swiftpm/calc/Package.swift', 'package/swiftpm/calc/Sources/Calc/Calc.swift'])
  })
})

test('pack says once when the facade still exports the starter function of init, and not for a facade without it', async () => {
  const skeleton = await fixture()
  const starter = { ...skeleton.exported.functions.find((fn: { name: string }) => fn.name === 'greet'), name: 'starterGreeting', abiName: 'bjs_starterGreeting' }
  await packed({ skeleton: { ...skeleton, exported: { ...skeleton.exported, functions: [starter, ...skeleton.exported.functions] } } }, async ({ printed }) => {
    const notices = printed.filter(line => line.includes('starterGreeting'))
    expect(notices).toHaveLength(1)
    expect(notices[0]).toStartWith('swiftstitch pack: ')
  })
  await packed({}, async ({ printed }) => {
    expect(printed.join('\n')).not.toContain('starterGreeting')
  })
})
