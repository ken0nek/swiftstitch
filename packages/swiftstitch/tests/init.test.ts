import { test, expect } from 'bun:test'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addMacOSFloor, facadeOf, facadeSource, formatPlan, JAVASCRIPTKIT_VERSION, pickLibrary, planInit, runInit, type PackageDump, type SwiftSymbol } from '../src/init'
import { parseConfig } from '../src/pack/config'

const library = (name: string, targets = [name]) => ({ name, targets, type: { library: ['automatic'] } })

const dump: PackageDump = {
  name: 'Hello',
  toolsVersion: { _version: '6.4.0' },
  platforms: [],
  products: [library('Hello')],
  targets: [{ name: 'Hello' }, { name: 'HelloTests' }],
  dependencies: [],
}

type Parameter = [name: string, type: string, internalName?: string]

function func(title: string, declaration: string, parameters: Parameter[] = [], returns = '()', extra: Partial<SwiftSymbol> = {}): SwiftSymbol {
  return {
    kind: { identifier: 'swift.func' },
    names: { title },
    pathComponents: [title],
    declarationFragments: [{ spelling: declaration }],
    functionSignature: {
      parameters: parameters.map(([name, type, internalName]) => ({ name, internalName, declarationFragments: [{ spelling: `${internalName ?? name}: ${type}` }] })),
      returns: [{ spelling: returns }],
    },
    ...extra,
  }
}

const greet = func('greet(_:)', 'func greet(_ name: String) -> String', [['name', 'String']], 'String')
const noFacade = { forwarded: [], leftOut: [], members: [] }
const plan = (changes: Partial<Parameters<typeof planInit>[0]> = {}) =>
  planInit({ dump, library: pickLibrary(changes.dump ?? dump), facade: facadeOf([greet], 'Hello'), exists: () => false, ...changes })

test('the JavaScriptKit that init adds is the one the example pins', async () => {
  const example = await readFile(join(import.meta.dirname, '../../../example/calc/Package.swift'), 'utf8')
  expect(example).toContain(`JavaScriptKit.git", exact: "${JAVASCRIPTKIT_VERSION}"`)
})

test('a plain public function is forwarded with its labels', () => {
  const { forwarded, leftOut } = facadeOf(
    [
      greet,
      func('count(a:in:)', 'func count(a: Int, in values: [Int]) -> Int?', [['a', 'Int'], ['in', '[Int]', 'values']], 'Int?'),
      func('reset()', 'func reset()'),
    ],
    'Hello',
  )
  expect(leftOut).toEqual([])
  expect(forwarded.map(({ source }) => source)).toEqual([
    '@JS public func greet(_ name: String) -> String { Hello.greet(name) }',
    '@JS public func count(a: Int, in values: [Int]) -> Int? { Hello.count(a: a, in: values) }',
    '@JS public func reset() { Hello.reset() }',
  ])
})

test('every function that is not plain is left out by name with a reason', () => {
  const int: Parameter[] = [['x', 'Int']]
  const symbols = [
    func('a(_:)', 'func a(_ x: inout Int)', [['x', 'inout Int']]),
    func('b(_:)', 'func b<T>(_ x: T) -> T', [['x', 'T']], 'T'),
    func('c(x:)', 'func c(x: Int = 3) -> Int', int, 'Int'),
    func('d()', '@discardableResult func d() throws -> Int', [], 'Int'),
    func('e()', 'func e() -> Int', [], 'Int', { availability: [{ domain: 'macOS' }] }),
    func('f()', '@MainActor func f()'),
    func('default(_:)', 'func `default`(_ in: Int)', [['in', 'Int']]),
    func('g(_:)', 'func g(_ x: Int) async -> Int', int, 'Int'),
    func('h(_:)', 'func h(_ x: Point) -> Int', [['x', 'Point']], 'Int'),
    func('i(_:)', 'func i(_ x: Int)', int),
    func('i(x:)', 'func i(x: Int)', int),
    func('j(_:)', 'func j(_ x: Int64?)', [['x', 'Int64?']]),
    func('starterGreeting()', 'func starterGreeting()'),
  ]
  const { forwarded, leftOut } = facadeOf(symbols, 'Hello')
  expect(forwarded).toEqual([])
  expect(leftOut.map(({ title }) => title)).toEqual(symbols.map(symbol => symbol.names.title))
  expect(Object.fromEntries(leftOut.map(({ title, reason }) => [title, reason]))).toMatchObject({
    'a(_:)': 'it uses a type init does not write',
    'c(x:)': 'it has a default value',
    'd()': 'it throws',
    'e()': 'it has an @available limit',
    'f()': 'it has an attribute',
    'default(_:)': 'it is not a plain function',
    'g(_:)': 'it is async',
    'i(x:)': 'its name is not unique',
  })
})

const symbol = (kind: string, path: string[], title = path.at(-1)!): SwiftSymbol => ({ kind: { identifier: `swift.${kind}` }, names: { title }, pathComponents: path, declarationFragments: [] })

test('what is not a free function is named under its type, and what no wrapper could call is not', () => {
  const symbols = [
    symbol('struct', ['Parser']),
    symbol('init', ['Parser', 'init(modifiers:)']),
    symbol('method', ['Parser', 'html(from:)']),
    symbol('type.method', ['Parser', 'make()']),
    symbol('property', ['Parser', 'title']),
    symbol('enum', ['Parser', 'Target'], 'Parser.Target'),
    symbol('enum.case', ['Parser', 'Target', 'links'], 'Parser.Target.links'),
    symbol('typealias', ['Parser', 'Input'], 'Parser.Input'),
    symbol('method', ['String', 'shout()']),
    symbol('var', ['limit']),
    greet,
  ]
  const facade = facadeOf(symbols, 'Hello')
  expect(facade.forwarded.map(({ name }) => name)).toEqual(['greet'])
  expect(facade.members).toEqual([
    { owner: 'Parser', names: ['init(modifiers:)', 'html(from:)', 'make()', 'title'] },
    { owner: 'Parser.Target', names: [] },
    { owner: 'String', names: ['shout()'] },
    { owner: 'Hello', names: ['limit'] },
  ])
  const summary = formatPlan(plan({ facade }), { dryRun: false })
  expect(summary).toContain('not free functions')
  expect(summary).toContain('\n  Parser: init(modifiers:), html(from:), make(), title\n  Parser.Target\n')
})

test('a library with no free function is told that nothing of it is exported yet', () => {
  const facade = facadeOf([symbol('struct', ['Parser']), symbol('method', ['Parser', 'html(from:)'])], 'Hello')
  expect(formatPlan(plan({ facade }), { dryRun: false })).toContain('The facade exports nothing of your library yet')
  expect(formatPlan(plan(), { dryRun: false })).not.toContain('nothing of your library')
})

test('a type named like its module leaves every function out', () => {
  const type: SwiftSymbol = { kind: { identifier: 'swift.struct' }, names: { title: 'Hello' }, pathComponents: ['Hello'], declarationFragments: [] }
  const { forwarded, leftOut } = facadeOf([type, greet], 'Hello')
  expect(forwarded).toEqual([])
  expect(leftOut[0].reason).toContain('type named Hello')
})

test('the facade has the starter function and imports the library by its module name', () => {
  const source = facadeSource('my_lib', noFacade)
  expect(source).toContain('import my_lib\nimport JavaScriptKit\n')
  expect(source).toContain('@JS public func starterGreeting(_ name: String) -> String { "Hello, \\(name)" }')
  expect(source).not.toContain('//')
})

test('the executable starts the event loop only in WebAssembly, so the package still builds on macOS 13', () => {
  const source = plan().files.find(file => file.path === 'Sources/HelloWasm/HelloWasm.swift')!.contents
  expect(source).toMatch(/#if os\(WASI\)\n\s*JavaScriptEventLoop\.installGlobalExecutor\(\)\n\s*#endif/)
})

test('the one library product is taken, and its target names the facade', () => {
  expect(pickLibrary(dump)).toEqual({ product: 'Hello', target: 'Hello' })
  expect(pickLibrary({ ...dump, products: [library('Kit', ['Core', 'Extra'])] })).toEqual({ product: 'Kit', target: 'Core' })
})

test('no library product and several both stop with what to type', () => {
  expect(() => pickLibrary({ ...dump, products: [{ name: 'tool', targets: ['tool'], type: { executable: null } }] })).toThrow('swift package add-product')
  const several = { ...dump, products: [library('A'), library('B')] }
  expect(() => pickLibrary(several)).toThrow(/A, B.*--product/)
  expect(pickLibrary(several, 'B')).toEqual({ product: 'B', target: 'B' })
  expect(() => pickLibrary(several, 'C')).toThrow('no library product `C`')
})

test('a new package gets the dependency, two targets, one product and the files pack and verify read', () => {
  const { commands, files, skipped } = plan()
  expect(commands.map(command => command.slice(2).join(' '))).toEqual([
    `add-dependency https://github.com/swiftwasm/JavaScriptKit.git --exact ${JAVASCRIPTKIT_VERSION}`,
    'add-target HelloJS --dependencies Hello',
    'add-target-dependency JavaScriptKit HelloJS --package JavaScriptKit',
    'add-setting --target HelloJS --swift experimentalFeature=Extern',
    'add-target-plugin BridgeJS HelloJS --package JavaScriptKit',
    'add-target HelloWasm --type executable --dependencies HelloJS',
    'add-target-dependency JavaScriptEventLoop HelloWasm --package JavaScriptKit',
    'add-product HelloWasm --type executable --targets HelloWasm',
  ])
  expect(files.map(file => file.path)).toEqual([
    'Sources/HelloJS/HelloJS.swift',
    'Sources/HelloWasm/HelloWasm.swift',
    'swiftstitch.json',
    'verify/cases.mjs',
    'verify/expected.json',
    'verify/swiftpm/main.swift',
  ])
  expect(skipped).toEqual([])
  const config = files.find(file => file.path === 'swiftstitch.json')!
  expect(parseConfig(JSON.parse(config.contents))).toEqual({
    name: 'hello',
    version: '0.1.0',
    wasm: { product: 'HelloWasm' },
    swiftpm: { product: 'Hello', source: false },
    emit: { facade: 'HelloJS', core: 'Hello', typePrefix: '' },
  })
})

test('the starter cases call what the starter facade exports, and every runtime has a result', async () => {
  const { files } = plan()
  const source = (path: string) => files.find(file => file.path === path)!.contents
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-cases-'))
  try {
    await writeFile(join(dir, 'cases.mjs'), source('verify/cases.mjs'))
    const { run } = await import(join(dir, 'cases.mjs'))
    const reported = await run({ starterGreeting: (name: string) => `Hello, ${name}` })
    const expected = JSON.parse(source('verify/expected.json'))
    expect(reported.starterGreeting).toBe(expected.starterGreeting.byRuntime.node)
    expect(expected.starterGreeting.byRuntime.browser).toBe(expected.starterGreeting.byRuntime.node)
    expect(source('verify/swiftpm/main.swift')).toContain('out["libraryImported"] = true')
    expect(expected.libraryImported).toEqual({ byRuntime: { swiftpm: true } })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a package with no platforms gets the macOS version JavaScriptKit needs, and one that names platforms is told', () => {
  expect(plan().macOSFloor).toBe('add')
  const named = (version: string) => plan({ dump: { ...dump, platforms: [{ platformName: 'macos', version }] } })
  expect(named('13.0').macOSFloor).toBeUndefined()
  expect(named('14.0').macOSFloor).toBeUndefined()
  expect(named('10.15').macOSFloor).toBe('tell')
  expect(formatPlan(named('10.15'), { dryRun: false })).toContain('.macOS(.v13)')
  expect(plan({ dump: { ...dump, platforms: [{ platformName: 'ios', version: '17.0' }] } }).macOSFloor).toBe('tell')
})

test('the macOS version goes after the name, or the default localization when there is one', () => {
  expect(addMacOSFloor('let package = Package(\n    name: "A",\n    products: []\n)')).toBe(
    'let package = Package(\n    name: "A",\n    platforms: [.macOS(.v13)],\n    products: []\n)',
  )
  expect(addMacOSFloor('Package(\n  name: "A",\n  defaultLocalization: "en",\n  targets: [])')).toContain('"en",\n  platforms: [.macOS(.v13)],\n  targets')
  expect(() => addMacOSFloor('let name = "A"\nlet package = Package(name: name)')).toThrow('platforms: [.macOS(.v13)]')
})

test('what is there is skipped by name, and nothing is planned for it', () => {
  const there = { ...dump, targets: [...dump.targets, { name: 'HelloJS' }, { name: 'HelloWasm' }], products: [...dump.products, { name: 'HelloWasm', targets: ['HelloWasm'], type: { executable: null } }], dependencies: [{ sourceControl: [{ identity: 'javascriptkit' }] }] }
  const again = plan({ dump: there, exists: () => true, facade: noFacade })
  expect(again.commands).toEqual([])
  expect(again.files).toEqual([])
  expect(again.skipped.map(({ what }) => what)).toEqual([
    'the JavaScriptKit dependency',
    'the target HelloJS',
    'the target HelloWasm',
    'the product HelloWasm',
    'swiftstitch.json',
    'the test cases',
  ])
  expect(formatPlan(again, { dryRun: false })).not.toContain('The facade')
})

test('test cases are written together or not at all, and never for a facade init did not write', () => {
  const partial = plan({ exists: path => path === 'verify/expected.json' })
  expect(partial.files.map(file => file.path).filter(path => path.startsWith('verify/'))).toEqual([])
  const ownFacade = plan({ dump: { ...dump, targets: [...dump.targets, { name: 'HelloJS' }] }, exists: path => path === 'Sources/HelloJS' })
  expect(ownFacade.files.map(file => file.path).filter(path => path.startsWith('verify/'))).toEqual([])
})

test('a directory that would become a target by accident stops init', () => {
  expect(() => plan({ exists: path => path === 'Sources/HelloJS' })).toThrow('Sources/HelloJS exists')
})

test('the config init writes keeps the Swift source out, in so many words, and the summary says how to ship it', () => {
  const config = JSON.parse(plan().files.find(file => file.path === 'swiftstitch.json')!.contents)
  expect(config.swiftpm).toEqual({ product: 'Hello', source: false })
  expect(formatPlan(plan(), { dryRun: false })).toMatch(/will not hold your Swift source[^]*`swiftpm\.source`[^]*swiftstitch\.json/)
})

test('the last lines are the two commands, with the tarball name of the config', () => {
  const lines = (config?: { name: string; version: string }) => formatPlan(plan({ config }), { dryRun: false }).split('\n').slice(-2)
  expect(lines()).toEqual(['  npx swiftstitch pack --out out', '  npx swiftstitch verify out/hello-0.1.0.tgz'])
  expect(lines({ name: '@me/kit', version: '1.2.0' })[1]).toBe('  npx swiftstitch verify out/me-kit-1.2.0.tgz')
})

test('the summary asks for a first case, and it is about a function of the package', () => {
  const summary = formatPlan(plan(), { dryRun: false })
  expect(summary).toContain('none of yours')
  expect(summary).toContain('Write the first case for greet:')
  const types = facadeOf([symbol('struct', ['Parser'])], 'Hello')
  expect(formatPlan(plan({ facade: types }), { dryRun: false })).toContain('Write a wrapper in Sources/HelloJS/HelloJS.swift, and its first case:')
})

const manifest = '// swift-tools-version:6.4\nlet package = Package(\n    name: "Hello",\n)\n'

const fakeSwift = `
while [ "$1" = package ] || [ "$1" = --scratch-path ]; do
  if [ "$1" = --scratch-path ]; then scratch="$2"; shift; fi
  shift
done
case "$1" in
  "$FAIL_ON") echo "cannot edit" >&2; exit 1 ;;
  dump-package) cat "$FAKE/dump.json" ;;
  dump-symbol-graph) mkdir -p "$scratch/out" && cp "$FAKE/symbols.json" "$scratch/out/Hello.symbols.json"
    mkdir -p "$scratch/out/twice" && cp "$FAKE/symbols.json" "$scratch/out/twice/Hello.symbols.json"
    if [ -f "$FAKE/extension.json" ]; then cp "$FAKE/extension.json" "$scratch/out/Hello@Swift.symbols.json"; fi ;;
  *) echo "// $*" >> Package.swift ;;
esac
`

async function withPackage(body: (packageDir: string) => Promise<void>, failOn = 'none'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-init-test-'))
  const before = { PATH: process.env.PATH, FAKE: process.env.FAKE, FAIL_ON: process.env.FAIL_ON }
  try {
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'bin/swift'), `#!/bin/sh\n${fakeSwift}`)
    await chmod(join(root, 'bin/swift'), 0o755)
    await writeFile(join(root, 'dump.json'), JSON.stringify(dump))
    await writeFile(join(root, 'symbols.json'), JSON.stringify({ symbols: [greet] }))
    const packageDir = join(root, 'package')
    await mkdir(packageDir)
    await writeFile(join(packageDir, 'Package.swift'), manifest)
    Object.assign(process.env, { PATH: `${join(root, 'bin')}:${before.PATH}`, FAKE: root, FAIL_ON: failOn })
    await body(packageDir)
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true })
  }
}

test('init writes the files and edits the manifest; --dry-run does neither', async () => {
  await withPackage(async packageDir => {
    const dry = await runInit({ packageDir, dryRun: true })
    expect(await readdir(packageDir)).toEqual(['Package.swift'])
    expect(await readFile(join(packageDir, 'Package.swift'), 'utf8')).toBe(manifest)
    expect(formatPlan(dry, { dryRun: true })).toContain('Hello.greet(name)')

    await runInit({ packageDir, dryRun: false })
    expect(await readFile(join(packageDir, 'Sources/HelloJS/HelloJS.swift'), 'utf8')).toContain('Hello.greet(name)')
    expect(await readFile(join(packageDir, 'Package.swift'), 'utf8')).toContain('// add-product HelloWasm')
    expect(await readFile(join(packageDir, 'Package.swift'), 'utf8')).toContain('platforms: [.macOS(.v13)],')
  })
})

test('a manifest too old to edit stops init with one sentence, before anything is built or written', async () => {
  for (const [version, shown] of [['5.7.0', '5.7'], ['5.2.0', '5.2'], ['4.0.0', '4.0']]) {
    await withPackage(async packageDir => {
      await writeFile(join(process.env.FAKE!, 'dump.json'), JSON.stringify({ ...dump, toolsVersion: { _version: version } }))
      for (const dryRun of [true, false]) {
        const error = await runInit({ packageDir, dryRun }).catch((err: Error) => err)
        expect((error as Error).message).toBe(
          `Package.swift has swift-tools-version ${shown}, and init needs 5.8 or newer: change its first line to \`// swift-tools-version:5.8\`, check that \`swift build\` still passes, and run init again.`,
        )
      }
      expect(await readdir(packageDir)).toEqual(['Package.swift'])
    }, 'dump-symbol-graph')
  }
})

test('the oldest tools version SwiftPM can edit is taken', async () => {
  await withPackage(async packageDir => {
    await writeFile(join(process.env.FAKE!, 'dump.json'), JSON.stringify({ ...dump, toolsVersion: { _version: '5.8.0' } }))
    await runInit({ packageDir, dryRun: false })
    expect(await readdir(packageDir)).toContain('swiftstitch.json')
  })
})

test('members the library adds to a type of another module are read too', async () => {
  await withPackage(async packageDir => {
    await writeFile(join(process.env.FAKE!, 'extension.json'), JSON.stringify({ symbols: [symbol('method', ['String', 'shout()'])] }))
    const { facade } = await runInit({ packageDir, dryRun: true })
    expect(facade.members).toEqual([{ owner: 'String', names: ['shout()'] }])
    expect(facade.forwarded.map(({ name }) => name)).toEqual(['greet'])
  })
})

test('a package whose facade is there is not built again to read its functions', async () => {
  await withPackage(async packageDir => {
    await writeFile(join(process.env.FAKE!, 'dump.json'), JSON.stringify({ ...dump, targets: [...dump.targets, { name: 'HelloJS' }] }))
    await runInit({ packageDir, dryRun: true })
  }, 'dump-symbol-graph')
})

test('a manifest SwiftPM cannot edit leaves the package as it was', async () => {
  await withPackage(async packageDir => {
    await expect(runInit({ packageDir, dryRun: false })).rejects.toThrow(/as it was[^]*cannot edit/)
    expect(await readdir(packageDir)).toEqual(['Package.swift'])
    expect(await readFile(join(packageDir, 'Package.swift'), 'utf8')).toBe(manifest)
  }, 'add-target-plugin')
})

test('outside a Swift package init says so', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-empty-'))
  try {
    await expect(runInit({ packageDir: dir, dryRun: false })).rejects.toThrow('no Package.swift')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the summary says to delete the starter function, and still ends with the two commands', () => {
  const summary = formatPlan(plan(), { dryRun: false })
  expect(summary).toMatch(/[Dd]elete `?starterGreeting`?[^]*Sources\/HelloJS\/HelloJS\.swift/)
  expect(summary.split('\n').slice(-2)).toEqual(['  npx swiftstitch pack --out out', '  npx swiftstitch verify out/hello-0.1.0.tgz'])
})

test('the README tells a person to delete the starter function its first run leaves in the facade', async () => {
  const readme = await readFile(join(import.meta.dirname, '../../../README.md'), 'utf8')
  const afterTheBlock = readme.slice(readme.indexOf("cat > verify/expected.json <<'EOF'"))
  expect(afterTheBlock.length).toBeLessThan(readme.length)
  expect(afterTheBlock).toContain('starterGreeting')
})

test('the README shows the packed example to install with no Swift, above the first run', async () => {
  const readme = await readFile(join(import.meta.dirname, '../../../README.md'), 'utf8')
  const install = readme.match(/^npm install https:\/\/github\.com\/ken0nek\/swiftstitch\/releases\/download\/v\d+\.\d+\.\d+\/calc-\d+\.\d+\.\d+\.tgz$/m)
  expect(install).not.toBeNull()
  expect(readme.indexOf(install![0])).toBeLessThan(readme.indexOf('## First run'))
})
