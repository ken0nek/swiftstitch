import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ndkBin } from './pack/android.ts'
import { findWasmOpt, installedSdks, swiftSdkId, swiftVersion } from './pack/builders.ts'
import { capture, DOCTOR_HINT } from './run.ts'
import { findBrowser } from './verify/browser.ts'

/** The `swift-tools-version` of JavaScriptKit 0.65.0, whose plugins `pack` runs. */
const SWIFT_FLOOR = '6.3'

/** The version the examples pass `node`, `browser` and `swiftpm` on, and the checksums swift.org publishes for its SDKs. */
export const TESTED_SWIFT = {
  version: '6.4.4',
  wasmSdkChecksum: '01e9c7af493f398d545050d5279901fff0fd9f3d0bd2fb345fd5ea862063a734',
  androidSdkChecksum: '02cbb6152920de71709c135d21e4b6797ee136825f834ed68396246f4a20f770',
}

const SWIFT_PAGE = 'https://www.swift.org/install/'
const SWIFT_RELEASES = 'https://www.swift.org/api/v1/install/releases.json'
const ANDROID_PAGE = 'https://www.swift.org/documentation/articles/swift-sdk-for-android-getting-started.html'

export interface Toolchain {
  version: string
  id: string
}

export interface Lookup {
  env: Record<string, string | undefined>
  platform: string
  nodeFloor: string
  /** What the command printed, or `undefined` when it is missing or fails. */
  run(command: string[], env?: Record<string, string>): Promise<string | undefined>
  browser(): string | undefined
  wasmOpt(): string | undefined
  ndkBin(): Promise<string>
  toolchains(): Promise<Toolchain[]>
}

export interface Check {
  name: string
  group: 'basic' | 'optional' | 'experimental'
  ok: boolean
  found?: string
  fix?: string
}

export function atLeast(version: string, floor: string): boolean {
  const have = version.split('.').map(Number)
  const need = floor.split('.').map(Number)
  for (let i = 0; i < need.length; i++) {
    if ((have[i] ?? 0) !== need[i]) return (have[i] ?? 0) > need[i]
  }
  return true
}

function isXcodeSwift(versionOutput: string): boolean {
  return versionOutput.includes('(swiftlang-')
}

const SDK_RELEASES = {
  wasm: { name: 'Wasm SDK', checksum: TESTED_SWIFT.wasmSdkChecksum },
  android: { name: 'Android SDK', checksum: TESTED_SWIFT.androidSdkChecksum },
}

// Not a link to Swift's own guides: their commands are for the newest release only.
function sdkCommand(platform: 'wasm' | 'android', version: string): string {
  const { name, checksum } = SDK_RELEASES[platform]
  const url = `https://download.swift.org/swift-${version}-release/${platform}-sdk/swift-${version}-RELEASE/${swiftSdkId(version, platform)}.artifactbundle.tar.gz`
  return version === TESTED_SWIFT.version
    ? `swift sdk install ${url} --checksum ${checksum}`
    : `swift sdk install ${url} --checksum <sum>, where <sum> is the checksum of "${name}" under ${version} in ${SWIFT_RELEASES}`
}

async function newestSelectable(lookup: Lookup, toolchains: readonly Toolchain[]): Promise<Toolchain | undefined> {
  const candidates = toolchains
    .filter(({ version }) => atLeast(version, SWIFT_FLOOR))
    .sort((a, b) => (atLeast(a.version, b.version) ? -1 : 1))
  for (const toolchain of candidates) {
    // Not offered on its name alone: a version manager's `swift` may ignore TOOLCHAINS.
    const output = await lookup.run(['swift', '--version'], { TOOLCHAINS: toolchain.id })
    if (output && !isXcodeSwift(output) && swiftVersion(output) === toolchain.version) return toolchain
  }
  return undefined
}

interface SwiftInUse {
  version?: string
  /** The version, when this Swift can build for WebAssembly. */
  usable?: string
  /** The Swift to install the SDKs of. */
  target: string
  /** The line that selects an installed toolchain and its SDK. */
  selectPair?: string
  fix: string
}

async function inspectSwift(lookup: Lookup, output: string | undefined, sdks: readonly string[]): Promise<SwiftInUse> {
  const version = output && swiftVersion(output)
  const xcode = output !== undefined && isXcodeSwift(output)
  const usable = version && !xcode && atLeast(version, SWIFT_FLOOR) ? version : undefined
  const toolchains = await lookup.toolchains()
  const pair = await newestSelectable(lookup, toolchains.filter(({ version }) => sdks.includes(swiftSdkId(version, 'wasm'))))
  const alone = pair || usable ? undefined : await newestSelectable(lookup, toolchains)
  const selectPair = pair && `Swift ${pair.version} and its SDK are installed. Select them: export TOOLCHAINS=${pair.id}`
  const install = `Install Swift ${TESTED_SWIFT.version} from swift.org: ${SWIFT_PAGE}`
  const fix =
    selectPair ??
    (alone
      ? `Swift ${alone.version} from swift.org is installed, but this terminal uses another Swift. Select it: export TOOLCHAINS=${alone.id}. Then run doctor again.`
      : xcode
        ? `Xcode's Swift cannot build for WebAssembly. ${install}`
        : version
          ? `JavaScriptKit needs Swift ${SWIFT_FLOOR} or newer: ${SWIFT_PAGE}`
          : install)
  return { version, usable, target: usable ?? pair?.version ?? alone?.version ?? TESTED_SWIFT.version, selectPair, fix }
}

/** Not left to the SDK's name: Xcode's Swift can have the version of an installed SDK, and then fails only when it links. */
export async function refuseXcodeSwift(versionOutput: string, sdks: readonly string[]): Promise<void> {
  if (!isXcodeSwift(versionOutput)) return
  const { version, fix } = await inspectSwift(await machineLookup(), versionOutput, sdks)
  throw new Error(`pack builds for WebAssembly, and the \`swift\` on PATH (${version}, Xcode's own) cannot.\n${fix}\n${DOCTOR_HINT}`)
}

export async function checkTools(lookup: Lookup): Promise<Check[]> {
  const { env } = lookup
  const [swiftOutput, sdkOutput, nodeOutput, npmOutput, ndk, adbOutput, xcodeOutput] = await Promise.all([
    lookup.run(['swift', '--version']),
    lookup.run(['swift', 'sdk', 'list']),
    lookup.run(['node', '--version']),
    lookup.run(['npm', '--version']),
    lookup.ndkBin().catch(() => undefined),
    lookup.run(['adb', 'version']),
    lookup.platform === 'darwin' ? lookup.run(['xcodebuild', '-version']) : undefined,
  ])
  const sdks = installedSdks(sdkOutput ?? '')
  const swift = await inspectSwift(lookup, swiftOutput, sdks)
  const node = nodeOutput?.trim().replace(/^v/, '')
  const npm = npmOutput?.trim()

  const checks: Check[] = []
  const add = (group: Check['group'], name: string, found: string | undefined, fix: string, ok = found !== undefined) =>
    checks.push(ok ? { name, group, ok, found } : { name, group, ok, found, fix })

  add('basic', 'Node.js', node, `Install Node.js ${lookup.nodeFloor} or newer: https://nodejs.org/en/download`, node !== undefined && atLeast(node, lookup.nodeFloor))
  add('basic', 'npm', npm, 'npm comes with Node.js: https://nodejs.org/en/download')

  const found = swift.version && swiftOutput && isXcodeSwift(swiftOutput) ? `${swift.version}, Xcode's own` : swift.version
  add('basic', 'Swift', found, swift.fix, swift.usable !== undefined)

  const sdk = (platform: 'wasm' | 'android') => {
    const id = swift.version && swiftSdkId(swift.version, platform)
    return id && sdks.includes(id) ? id : undefined
  }
  const wasmSdkFix =
    swift.selectPair && swift.usable
      ? `${swift.selectPair}\nOr install the SDK of Swift ${swift.usable}: ${sdkCommand('wasm', swift.usable)}`
      : (swift.selectPair ?? sdkCommand('wasm', swift.target))
  add('basic', 'Swift SDK for WebAssembly', sdk('wasm'), wasmSdkFix)

  let browser: string | undefined
  let browserFix = 'Without one, the `browser` row of verify is skipped. Install Chrome, Chromium or Edge, or set SWIFTSTITCH_BROWSER=<path>.'
  try {
    browser = lookup.browser()
  } catch (error) {
    browserFix = (error as Error).message
  }
  add('optional', 'browser', browser, browserFix)
  add('optional', 'wasm-opt', lookup.wasmOpt(), 'Without it, the WebAssembly module is larger. Install Binaryen: https://github.com/WebAssembly/binaryen/releases, or brew install binaryen.')

  const androidSdkFix = swift.selectPair && sdks.includes(swiftSdkId(swift.target, 'android')) ? swift.selectPair : sdkCommand('android', swift.target)
  add('experimental', 'Swift SDK for Android', sdk('android'), androidSdkFix)
  add(
    'experimental',
    'Android NDK',
    ndk,
    `Install the version your Swift SDK for Android needs and set ANDROID_NDK_HOME to it: ${ANDROID_PAGE}`,
  )
  const adb = adbOutput?.match(/version (\S+)/)?.[1]
  add('experimental', 'adb', adb, 'Runs the Android rows of verify. Install the platform tools: https://developer.android.com/tools/releases/platform-tools')
  add('experimental', 'Android SDK', env.ANDROID_HOME, 'Builds the React Native Android app. Install Android Studio and set ANDROID_HOME: https://developer.android.com/studio')
  add('experimental', 'JDK', env.JAVA_HOME, 'Runs Gradle for the React Native Android app. Install a JDK and set JAVA_HOME: https://adoptium.net')
  if (lookup.platform === 'darwin') {
    const xcode = xcodeOutput?.match(/^Xcode (\S+)/)?.[1]
    add('experimental', 'Xcode', xcode, 'Builds the React Native iOS app. Install Xcode: https://developer.apple.com/xcode/')
  }
  return checks
}

export function ready(checks: readonly Check[]): boolean {
  return checks.every(check => check.ok || check.group !== 'basic')
}

export function formatChecks(checks: readonly Check[]): string {
  const rows = (group: Check['group']) =>
    checks
      .filter(check => check.group === group)
      .flatMap(({ ok, name, found, fix }) => [
        `  ${(ok ? 'ok' : found ? 'unusable' : 'missing').padEnd(8)} ${name}${found ? ` ${found}` : ''}`,
        ...(fix ? fix.split('\n').map(line => `           ${line}`) : []),
      ])
  const missing = checks.filter(check => !check.ok && check.group === 'basic').map(check => check.name)
  return [
    'Needed to pack and verify',
    ...rows('basic'),
    '',
    'Optional',
    ...rows('optional'),
    '',
    'Only for the Android and React Native targets (--experimental)',
    ...rows('experimental'),
    '',
    missing.length > 0 ? `Not ready. Missing: ${missing.join(', ')}.` : 'Ready to pack and verify.',
  ].join('\n')
}

async function swiftOrgToolchains(): Promise<Toolchain[]> {
  const toolchains: Toolchain[] = []
  for (const root of [join(homedir(), 'Library/Developer/Toolchains'), '/Library/Developer/Toolchains']) {
    for (const name of await readdir(root).catch(() => [])) {
      const version = name.match(/^swift-(\d+\.\d+(?:\.\d+)?)-RELEASE\.xctoolchain$/)?.[1]
      if (!version) continue
      const plist = join(root, name, 'Info.plist')
      const id = await capture(['plutil', '-extract', 'CFBundleIdentifier', 'raw', plist], { cwd: root }).catch(() => undefined)
      if (id) toolchains.push({ version, id: id.trim() })
    }
  }
  return toolchains
}

export async function machineLookup(): Promise<Lookup> {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { engines: { node: string } }
  return {
    env: process.env,
    platform: process.platform,
    nodeFloor: manifest.engines.node.replace('>=', ''),
    run: (command, env) => capture(command, { cwd: process.cwd(), env }).catch(() => undefined),
    browser: () => findBrowser(process.env),
    wasmOpt: () => findWasmOpt(process.env),
    ndkBin,
    toolchains: swiftOrgToolchains,
  }
}
