import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { atLeast } from './doctor.ts'
import { readJsonFile } from './json.ts'
import { CONFIG_FILE, parseConfig } from './pack/config.ts'
import { capture } from './run.ts'

/** The JavaScriptKit release whose output `pack` and `emit` read. */
export const JAVASCRIPTKIT_VERSION = '0.65.0'

const JAVASCRIPTKIT_URL = 'https://github.com/swiftwasm/JavaScriptKit.git'
// `swift package add-setting`, which adds `Extern`, refuses an older manifest.
const TOOLS_FLOOR = '5.8'
const MACOS_FLOOR = '13.0'
const MACOS_FLOOR_SOURCE = 'platforms: [.macOS(.v13)]'
export const STARTER = 'starterGreeting'
const FIRST_VERSION = '0.1.0'

export interface PackageDump {
  name: string
  toolsVersion: { _version: string }
  platforms: { platformName: string; version: string }[]
  products: { name: string; targets: string[]; type: Record<string, unknown> }[]
  targets: { name: string }[]
  dependencies: Record<string, { identity: string }[]>[]
}

export interface SwiftSymbol {
  kind: { identifier: string }
  names: { title: string }
  pathComponents: string[]
  declarationFragments: { spelling: string }[]
  functionSignature?: {
    parameters?: { name: string; internalName?: string; declarationFragments: { spelling: string }[] }[]
    returns?: { spelling: string }[]
  }
  availability?: unknown[]
}

export interface Facade {
  forwarded: { name: string; source: string }[]
  leftOut: { title: string; reason: string }[]
  /** The public API that is not a free function, by the type it belongs to. */
  members: { owner: string; names: string[] }[]
}

export interface InitPlan {
  commands: string[][]
  /** What `init` does when the package allows a macOS older than JavaScriptKit builds for. */
  macOSFloor?: 'add' | 'tell'
  files: { path: string; contents: string }[]
  skipped: { what: string; reason: string }[]
  facade: Facade
  config: { name: string; version: string }
}

export function pickLibrary(dump: PackageDump, product?: string): { product: string; target: string } {
  const libraries = dump.products.filter(candidate => 'library' in candidate.type)
  const names = libraries.map(library => library.name).join(', ')
  const chosen = product ? libraries.find(library => library.name === product) : libraries.length === 1 ? libraries[0] : undefined
  if (chosen) return { product: chosen.name, target: chosen.targets.includes(chosen.name) ? chosen.name : chosen.targets[0] }
  if (libraries.length === 0) {
    throw new Error(
      'Package.swift has no library product, and a Swift consumer of the npm package needs one. Add it with `swift package add-product <name> --targets <target>`, and run init again.',
    )
  }
  throw new Error(
    product
      ? `Package.swift has no library product \`${product}\`. It has: ${names}`
      : `Package.swift has ${libraries.length} library products: ${names}. Choose one with --product <name>.`,
  )
}

// Not every type BridgeJS takes, and no `Int64?`: the code JavaScriptKit 0.65.0 writes for that parameter does not compile.
const FORWARDED_TYPE = /^(?:(?:String|Bool|Int|Int32|Float|Double)\??|Int64|\[(?:String|Bool|Int|Int32|Int64|Float|Double)\])$/

const SPECIAL_FORMS: [RegExp, string][] = [
  [/\) async\b/, 'it is async'],
  [/\bthrows\b/, 'it throws'],
  [/ = /, 'it has a default value'],
  [/^@/, 'it has an attribute'],
]

const TYPES = new Set(['class', 'enum', 'protocol', 'struct'])
const MEMBERS = new Set(['init', 'method', 'property', 'subscript', 'type.method', 'type.property', 'type.subscript', 'var'])

function membersOf(symbols: readonly SwiftSymbol[], module: string): Facade['members'] {
  const owners = new Map<string, string[]>()
  for (const { kind, names, pathComponents } of symbols) {
    const form = kind.identifier.replace(/^swift\./, '')
    const isType = TYPES.has(form)
    if (!isType && !MEMBERS.has(form)) continue
    const owner = (isType ? pathComponents : pathComponents.slice(0, -1)).join('.') || module
    const known = owners.get(owner) ?? []
    owners.set(owner, isType ? known : [...known, names.title])
  }
  return [...owners].map(([owner, names]) => ({ owner, names }))
}

const joined = (fragments: { spelling: string }[] = []) => fragments.map(fragment => fragment.spelling).join('')

export function facadeOf(symbols: readonly SwiftSymbol[], module: string): Facade {
  const facade: Facade = { forwarded: [], leftOut: [], members: membersOf(symbols, module) }
  const functions = symbols.filter(symbol => symbol.kind.identifier === 'swift.func' && symbol.pathComponents.length === 1)
  const baseName = (symbol: SwiftSymbol) => symbol.names.title.split('(')[0]
  const shadowed = symbols.some(symbol => symbol.pathComponents.length === 1 && symbol.names.title === module)

  for (const symbol of functions) {
    const name = baseName(symbol)
    const declaration = joined(symbol.declarationFragments)
    const labels = symbol.names.title.slice(name.length + 1, -1).split(':').slice(0, -1)
    const parameters = (symbol.functionSignature?.parameters ?? []).map((parameter, i) => ({
      label: labels[i],
      name: parameter.internalName ?? parameter.name,
      type: joined(parameter.declarationFragments).replace(/^[^:]*: /, ''),
    }))
    const returned = joined(symbol.functionSignature?.returns)
    const result = returned === '()' ? '' : ` -> ${returned}`
    const signature = `func ${name}(${parameters
      .map(({ label, name, type }) => `${label === name ? name : `${label} ${name}`}: ${type}`)
      .join(', ')})${result}`

    const reason = shadowed
      ? `the module has a type named ${module} too, which hides the function from the facade`
      : functions.filter(other => baseName(other) === name).length > 1 || name === STARTER
        ? 'its name is not unique'
        : symbol.availability?.length
          ? 'it has an @available limit'
          : [...parameters.map(parameter => parameter.type), ...(result ? [returned] : [])].find(type => !FORWARDED_TYPE.test(type))
            ? 'it uses a type init does not write'
            : // Not a parse of the declaration: anything the plain form does not reproduce is left to a person.
              declaration !== signature
              ? (SPECIAL_FORMS.find(([form]) => form.test(declaration))?.[1] ?? 'it is not a plain function')
              : undefined
    if (reason) {
      facade.leftOut.push({ title: symbol.names.title, reason })
      continue
    }
    const passed = parameters.map(({ label, name }) => (label === '_' ? name : `${label}: ${name}`)).join(', ')
    facade.forwarded.push({ name, source: `@JS public ${signature} { ${module}.${name}(${passed}) }` })
  }
  return facade
}

const moduleName = (target: string) => target.replace(/[^A-Za-z0-9_]/g, '_')

export function facadeSource(module: string, facade: Facade): string {
  const exports = [`@JS public func ${STARTER}(_ name: String) -> String { "Hello, \\(name)" }`, ...facade.forwarded.map(({ source }) => source)]
  return `import ${module}\nimport JavaScriptKit\n\n${exports.join('\n\n')}\n`
}

// Not a bare call: on macOS the event loop needs 14.0, one version above what the rest of JavaScriptKit needs.
function executableSource(facade: string, executable: string): string {
  return `import ${facade}
import JavaScriptEventLoop

@main
struct ${executable}Main {
    static func main() {
        #if os(WASI)
        JavaScriptEventLoop.installGlobalExecutor()
        #endif
    }
}
`
}

export function addMacOSFloor(manifest: string): string {
  const edited = manifest.replace(
    /(\bPackage\(\s*?(\n?[ \t]*)name:\s*"[^"]*",(?:\s*defaultLocalization:\s*"[^"]*",)?)/,
    (_match, start: string, indent: string) => `${start}${indent || ' '}${MACOS_FLOOR_SOURCE},`,
  )
  if (edited === manifest) throw new Error(`could not find where to add \`${MACOS_FLOOR_SOURCE}\`. Add it to Package.swift, and run init again.`)
  return edited
}

const casesSource = `export async function run(api) {
  const out = {}
  out.starterGreeting = api.${STARTER}('JavaScript')
  return out
}
`

const expectedSource = `{
  "starterGreeting": { "byRuntime": { "node": "Hello, JavaScript", "browser": "Hello, JavaScript" } },
  "libraryImported": { "byRuntime": { "swiftpm": true } }
}
`

const swiftpmCasesSource = (module: string) => `import Foundation
import ${module}

var out: [String: Any] = [:]
out["libraryImported"] = true

let data = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
`

export function planInit(input: {
  dump: PackageDump
  library: { product: string; target: string }
  facade: Facade
  exists: (path: string) => boolean
  config?: { name: string; version: string }
}): InitPlan {
  const { dump, library, exists } = input
  const facadeTarget = `${library.target}JS`
  const executable = `${library.target}Wasm`
  const hasTarget = (name: string) => dump.targets.some(target => target.name === name)
  const plan: InitPlan = {
    commands: [],
    files: [],
    skipped: [],
    facade: input.facade,
    config: input.config ?? { name: dump.name.toLowerCase().replace(/[^a-z0-9._-]/g, '-'), version: FIRST_VERSION },
  }
  const command = (...args: string[]) => plan.commands.push(['swift', 'package', ...args])
  const write = (path: string, contents: string) =>
    exists(path) ? plan.skipped.push({ what: path, reason: 'it exists' }) : plan.files.push({ path, contents })

  for (const name of [facadeTarget, executable]) {
    if (!hasTarget(name) && exists(`Sources/${name}`)) {
      throw new Error(`Sources/${name} exists, but Package.swift has no target of that name. Move the directory or declare the target, and run init again.`)
    }
  }

  if (dump.dependencies.some(dependency => Object.values(dependency).flat().some(({ identity }) => identity === 'javascriptkit'))) {
    plan.skipped.push({ what: 'the JavaScriptKit dependency', reason: 'Package.swift has it' })
  } else {
    command('add-dependency', JAVASCRIPTKIT_URL, '--exact', JAVASCRIPTKIT_VERSION)
  }

  const macOS = dump.platforms.find(({ platformName }) => platformName === 'macos')?.version
  if (!macOS || !atLeast(macOS, MACOS_FLOOR)) plan.macOSFloor = dump.platforms.length === 0 ? 'add' : 'tell'

  const newFacade = !hasTarget(facadeTarget)
  if (newFacade) {
    command('add-target', facadeTarget, '--dependencies', library.target)
    command('add-target-dependency', 'JavaScriptKit', facadeTarget, '--package', 'JavaScriptKit')
    command('add-setting', '--target', facadeTarget, '--swift', 'experimentalFeature=Extern')
    command('add-target-plugin', 'BridgeJS', facadeTarget, '--package', 'JavaScriptKit')
    write(`Sources/${facadeTarget}/${facadeTarget}.swift`, facadeSource(moduleName(library.target), input.facade))
  } else {
    plan.skipped.push({ what: `the target ${facadeTarget}`, reason: 'Package.swift has it' })
  }

  if (hasTarget(executable)) {
    plan.skipped.push({ what: `the target ${executable}`, reason: 'Package.swift has it' })
  } else {
    command('add-target', executable, '--type', 'executable', '--dependencies', facadeTarget)
    command('add-target-dependency', 'JavaScriptEventLoop', executable, '--package', 'JavaScriptKit')
    write(`Sources/${executable}/${executable}.swift`, executableSource(moduleName(facadeTarget), moduleName(executable)))
  }
  if (dump.products.some(product => product.name === executable)) {
    plan.skipped.push({ what: `the product ${executable}`, reason: 'Package.swift has it' })
  } else {
    command('add-product', executable, '--type', 'executable', '--targets', executable)
  }

  const config = {
    ...plan.config,
    wasm: { product: executable },
    swiftpm: { product: library.product, source: false },
    emit: { facade: facadeTarget, core: library.target },
  }
  write(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`)

  // Not file by file: a table beside someone else's cases would expect results nothing reports.
  const table = [
    { path: 'verify/cases.mjs', contents: casesSource },
    { path: 'verify/expected.json', contents: expectedSource },
    { path: 'verify/swiftpm/main.swift', contents: swiftpmCasesSource(moduleName(library.target)) },
  ]
  if (table.some(({ path }) => exists(path))) plan.skipped.push({ what: 'the test cases', reason: 'verify/ has some' })
  else if (!newFacade) plan.skipped.push({ what: 'the test cases', reason: `they call a function that only a facade written by init has` })
  else plan.files.push(...table)
  return plan
}

async function readSymbols(packageDir: string, scratch: string, module: string): Promise<SwiftSymbol[]> {
  await capture(
    ['swift', 'package', '--scratch-path', scratch, 'dump-symbol-graph', '--minimum-access-level', 'public', '--skip-synthesized-members'],
    { cwd: packageDir },
  )
  // By name, because SwiftPM writes a graph twice. `Module@Other` holds what the module adds to the types of another.
  const graphs = new Map<string, string>()
  for (const path of await readdir(scratch, { recursive: true })) {
    const name = basename(path)
    if (name === `${module}.symbols.json` || (name.startsWith(`${module}@`) && name.endsWith('.symbols.json'))) graphs.set(name, path)
  }
  if (!graphs.has(`${module}.symbols.json`)) throw new Error(`\`swift package dump-symbol-graph\` wrote no symbols for ${module}`)
  const read = async (path: string) => (JSON.parse(await readFile(join(scratch, path), 'utf8')) as { symbols: SwiftSymbol[] }).symbols
  return (await Promise.all([...graphs].sort().map(([, path]) => read(path)))).flat()
}

function checkToolsVersion(dump: PackageDump): void {
  const version = dump.toolsVersion._version
  if (atLeast(version, TOOLS_FLOOR)) return
  throw new Error(
    `Package.swift has swift-tools-version ${version.replace(/\.0$/, '')}, and init needs ${TOOLS_FLOOR} or newer: change its first line to \`// swift-tools-version:${TOOLS_FLOOR}\`, check that \`swift build\` still passes, and run init again.`,
  )
}

async function apply(packageDir: string, plan: InitPlan): Promise<void> {
  const manifest = join(packageDir, 'Package.swift')
  const before = await readFile(manifest, 'utf8')
  const written: string[] = []
  try {
    for (const { path, contents } of plan.files) {
      const file = join(packageDir, path)
      const made = await mkdir(dirname(file), { recursive: true })
      if (made) written.push(made)
      await writeFile(file, contents, { flag: 'wx' })
      if (!made) written.push(file)
    }
    if (plan.macOSFloor === 'add') await writeFile(manifest, addMacOSFloor(before))
    for (const command of plan.commands) await capture(command, { cwd: packageDir })
  } catch (error) {
    await writeFile(manifest, before)
    for (const path of written) await rm(path, { recursive: true, force: true })
    throw new Error(`init stopped and put the package back as it was.\n${(error as Error).message}`)
  }
}

export function formatPlan(plan: InitPlan, options: { dryRun: boolean }): string {
  const lines: string[] = []
  if (plan.commands.length > 0) {
    lines.push(options.dryRun ? 'Would change Package.swift with:' : 'Changed Package.swift with:')
    for (const command of plan.commands) lines.push(`  ${command.join(' ')}`)
  }
  if (plan.macOSFloor === 'add') lines.push(`${options.dryRun ? 'Would add' : 'Added'} \`${MACOS_FLOOR_SOURCE}\` to Package.swift: JavaScriptKit does not build for an older macOS`)
  for (const { path, contents } of plan.files) {
    lines.push(`${options.dryRun ? 'Would write' : 'Wrote'} ${path}`)
    if (options.dryRun) lines.push(...contents.trimEnd().split('\n').map(line => (line ? `  ${line}` : '')))
  }
  for (const { what, reason } of plan.skipped) lines.push(`Skipped ${what}: ${reason}`)

  const { forwarded, leftOut, members } = plan.facade
  if (forwarded.length > 0) lines.push('', `The facade exports ${forwarded.map(({ name }) => name).join(', ')}.`)
  else if (leftOut.length + members.length > 0) lines.push('', 'The facade exports nothing of your library yet.')
  if (leftOut.length > 0) {
    lines.push('', 'The facade leaves these public functions out. Write a wrapper for each one you need:')
    for (const { title, reason } of leftOut) lines.push(`  ${title}: ${reason}`)
  }
  if (members.length > 0) {
    lines.push('', 'It leaves these out because they are not free functions. Write a wrapper for each one you need:')
    for (const { owner, names } of members) lines.push(`  ${owner}${names.length > 0 ? `: ${names.join(', ')}` : ''}`)
  }
  if (plan.macOSFloor === 'tell') {
    lines.push('', 'JavaScriptKit does not build for a macOS older than 13. Until `platforms` in Package.swift has', '`.macOS(.v13)` or newer, `swift build` and `swift test` fail on a Mac.')
  }
  if (plan.files.some(({ path }) => path === 'verify/cases.mjs')) {
    const facade = plan.files.find(({ path }) => path.endsWith('JS.swift'))?.path
    lines.push(
      '',
      `The test cases call ${STARTER}, a function in the facade, and none of yours.`,
      forwarded.length > 0 ? `Write the first case for ${forwarded[0].name}:` : `Write a wrapper in ${facade}, and its first case:`,
      '  verify/cases.mjs           call it from JavaScript',
      '  verify/swiftpm/main.swift  call your library with the same arguments',
      '  verify/expected.json       the result you expect, under the same name',
      `Then delete ${STARTER} from ${facade} and from verify/, or your package exports it.`,
    )
  }
  if (plan.files.some(({ path }) => path === CONFIG_FILE)) {
    lines.push('', 'The npm package will not hold your Swift source. To let other Swift packages use it from there, set', `\`swiftpm.source\` to true in ${CONFIG_FILE}.`)
  }
  lines.push('', 'Next:', '  npx swiftstitch pack --out out', `  npx swiftstitch verify out/${tarballName(plan.config)}`)
  return lines.join('\n')
}

function tarballName({ name, version }: { name: string; version: string }): string {
  return `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
}

/** Writes what `pack` and `verify` read into an existing Swift package. It never replaces a file. */
export async function runInit(options: { packageDir: string; dryRun: boolean; product?: string }): Promise<InitPlan> {
  const packageDir = resolve(options.packageDir)
  const exists = (path: string) => existsSync(join(packageDir, path))
  if (!exists('Package.swift')) throw new Error(`no Package.swift in ${packageDir}. Run init in a Swift package.`)

  const scratch = await mkdtemp(join(tmpdir(), 'swiftstitch-init-'))
  try {
    const dump = JSON.parse(await capture(['swift', 'package', '--scratch-path', scratch, 'dump-package'], { cwd: packageDir })) as PackageDump
    checkToolsVersion(dump)
    const library = pickLibrary(dump, options.product)
    const module = moduleName(library.target)
    const config = exists(CONFIG_FILE) ? parseConfig(await readJsonFile(join(packageDir, CONFIG_FILE))) : undefined
    const hasFacade = dump.targets.some(({ name }) => name === `${library.target}JS`)
    const facade = hasFacade ? { forwarded: [], leftOut: [], members: [] } : facadeOf(await readSymbols(packageDir, scratch, module), module)
    const plan = planInit({ dump, library, exists, config, facade })
    if (!options.dryRun) await apply(packageDir, plan)
    return plan
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
