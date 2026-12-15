import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { checkTools, formatChecks, machineLookup, ready } from './doctor.ts'
import { runEmit } from './emit/index.ts'
import { formatPlan, runInit } from './init.ts'
import { runPack } from './pack/index.ts'
import { formatResults, formatResultsJson, runVerify, verified } from './verify/index.ts'

const usage = `Pack a Swift package into one npm package, then check it in Node, in a browser and against the same Swift running natively.

usage: swiftstitch doctor
       swiftstitch init [--package-dir <dir>] [--product <name>] [--dry-run]
       swiftstitch pack [--package-dir <dir>] [--out <dir>] [--wasm-sdk <id>] [--android-sdk <id>] [--brotli] [--experimental]
       swiftstitch verify <tarball> [--package-dir <dir>] [--device <adb serial>] [--simulator <udid>]
                          [--react-native-app <dir>] [--json] [--keep] [--experimental]
       swiftstitch emit [--package-dir <dir>] --experimental
       swiftstitch --skill
       swiftstitch --version

doctor  checks the tools on this machine and says how to install a missing one
init    adds a @JS facade, swiftstitch.json and starter test cases to a Swift package, and replaces no file
pack    builds the package, adds checks that refuse an integer Swift cannot hold, and prints the path of the tarball
verify  installs the tarball in clean projects and compares each result with verify/expected.json
emit    writes the Nitro and Android sources from the @JS facade

--package-dir <dir>       the Swift package (default: the current directory)
--product <name>          the library to export (default: the only library product)
--dry-run                 print what init would write and write nothing
--out <dir>               where the tarball goes (default: the current directory)
--wasm-sdk <id>           the Swift SDK for WebAssembly (default: the one named after the swift on PATH)
--android-sdk <id>        the Swift SDK for Android (same default)
--brotli                  record the WebAssembly module's size after Brotli too, which takes 10 seconds or more
--device <adb serial>     run the Android rows on this device or emulator
--simulator <udid>        run the React Native iOS row on this booted simulator
--react-native-app <dir>  the app the React Native rows build
--json                    print the rows of verify as a JSON array: runtime, status, ok, passed, total and failing
--keep                    leave the test projects on disk and print where they are
--experimental            include the Android and React Native targets
--skill                   print the instructions a coding agent needs to add SwiftStitch to a Swift package
--version                 print the version

exit codes: 0 done, 1 a run failed (a build, a missing tool, a verify row that differs), 2 the command line is wrong`

class UsageError extends Error {}

const options = {
  'package-dir': { type: 'string' },
  product: { type: 'string' },
  'dry-run': { type: 'boolean' },
  out: { type: 'string' },
  'wasm-sdk': { type: 'string' },
  'android-sdk': { type: 'string' },
  brotli: { type: 'boolean' },
  device: { type: 'string' },
  simulator: { type: 'string' },
  'react-native-app': { type: 'string' },
  json: { type: 'boolean' },
  keep: { type: 'boolean' },
  experimental: { type: 'boolean' },
} as const

type Flag = keyof typeof options
type Values = { [F in Flag]?: (typeof options)[F]['type'] extends 'string' ? string : boolean }

const commandFlags: Record<string, readonly Flag[]> = {
  doctor: [],
  init: ['package-dir', 'product', 'dry-run'],
  pack: ['package-dir', 'out', 'wasm-sdk', 'android-sdk', 'brotli', 'experimental'],
  verify: ['package-dir', 'device', 'simulator', 'react-native-app', 'json', 'keep', 'experimental'],
  emit: ['package-dir', 'experimental'],
}

function parse(command: string, args: string[], { positionals = 0 } = {}): { values: Values; positionals: string[] } {
  const table = Object.fromEntries(commandFlags[command].map(flag => [flag, options[flag]]))
  const help = `Run \`swiftstitch ${command} --help\` for usage.`
  try {
    const parsed = parseArgs({ args, options: table, allowPositionals: positionals > 0 })
    if (parsed.positionals.length > positionals) throw new UsageError(`swiftstitch ${command}: unexpected argument \`${parsed.positionals[positionals]}\`. ${help}`)
    return { values: parsed.values as Values, positionals: parsed.positionals }
  } catch (err) {
    if (err instanceof Error && 'code' in err && String(err.code).startsWith('ERR_PARSE_ARGS_')) {
      throw new UsageError(`swiftstitch ${command}: ${err.message.split('\n')[0].replace(/\.$/, '')}. ${help}`)
    }
    throw err
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(usage)
    return
  }
  switch (command) {
    case 'doctor':
      return doctor(rest)
    case 'init':
      return init(rest)
    case 'pack':
      return pack(rest)
    case 'verify':
      return verify(rest)
    case 'emit':
      return emit(rest)
    case '--skill':
      process.stdout.write(await readFile(new URL('../skills/swiftstitch/SKILL.md', import.meta.url), 'utf8'))
      return
    case '--version':
      console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version)
      return
    case '--help':
    case '-h':
      console.log(usage)
      return
    case undefined:
      throw new UsageError('swiftstitch: no command given. Run `swiftstitch --help` for usage.')
    default:
      throw new UsageError(`swiftstitch: unknown command \`${command}\`. Run \`swiftstitch --help\` for usage.`)
  }
}

function experimentalByDefault(): boolean {
  return process.env.SWIFTSTITCH_EXPERIMENTAL === '1'
}

async function doctor(rest: string[]): Promise<void> {
  parse('doctor', rest)
  const checks = await checkTools(await machineLookup())
  console.log(formatChecks(checks))
  if (!ready(checks)) process.exitCode = 1
}

async function init(rest: string[]): Promise<void> {
  const { values } = parse('init', rest)
  const packageDir = values['package-dir'] ?? process.cwd()
  console.log(formatPlan(await runInit({ packageDir, product: values.product, dryRun: values['dry-run'] ?? false }), { dryRun: values['dry-run'] ?? false }))
}

async function pack(rest: string[]): Promise<void> {
  const { values } = parse('pack', rest)
  const { tarball } = await runPack({
    packageDir: values['package-dir'] ?? process.cwd(),
    outDir: values.out ?? process.cwd(),
    experimental: values.experimental ?? experimentalByDefault(),
    wasmSdk: values['wasm-sdk'],
    androidSdk: values['android-sdk'],
    brotli: values.brotli ?? false,
  })
  console.log(tarball)
}

async function verify(rest: string[]): Promise<void> {
  const { values, positionals } = parse('verify', rest, { positionals: 1 })
  const [tarball] = positionals
  if (tarball === undefined) throw new UsageError('swiftstitch verify: no tarball given. Run `swiftstitch verify --help` for usage.')
  const json = values.json ?? false

  // Not stdout for the `--keep` line under `--json`: what reads stdout parses it whole.
  const results = await runVerify({
    tarball,
    packageDir: values['package-dir'] ?? process.cwd(),
    experimental: values.experimental ?? experimentalByDefault(),
    device: values.device,
    simulator: values.simulator,
    reactNativeApp: values['react-native-app'],
    keep: values.keep ?? false,
    log: json ? console.error : console.log,
  })
  console.log(json ? formatResultsJson(results) : formatResults(results))
  if (!verified(results)) process.exitCode = 1
}

async function emit(rest: string[]): Promise<void> {
  const { values } = parse('emit', rest)
  const paths = await runEmit({ packageDir: values['package-dir'] ?? process.cwd(), experimental: values.experimental ?? experimentalByDefault() })
  for (const path of paths) console.log(path)
}

main(process.argv.slice(2)).catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  // Not process.exit(), here or above: it drops what a pipe has not taken yet, which is all but the first 64 KB.
  process.exitCode = err instanceof UsageError ? 2 : 1
})
