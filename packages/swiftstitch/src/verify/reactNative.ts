import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { listen, readJson } from '../listen.ts'
import { capture, run } from '../run.ts'
import { CASES_DIR } from './consumers.ts'

export const REACT_NATIVE_RUNTIME = 'react-native-ios'
export const REACT_NATIVE_ANDROID_RUNTIME = 'react-native-android'

const REPORT_TIMEOUT_MS = 120_000

type Report = { results?: Record<string, unknown>; error?: string }

export function reactNativeRunnerSource(options: { packageName: string; appName: string; reportUrl: string }): string {
  return `import { AppRegistry } from 'react-native'

function report(body) {
  return fetch('${options.reportUrl}', {
    method: 'POST',
    body: JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)),
  })
}

async function main() {
  const { init } = require('${options.packageName}')
  const { run } = require('./${CASES_DIR}/cases.mjs')
  const { exports } = await init()
  return run(exports)
}

main().then(
  results => report({ results }),
  error => report({ error: String(error && error.stack ? error.stack : error) }),
)

AppRegistry.registerComponent('${options.appName}', () => () => null)
`
}

export function spmSetupCommand(): string[] {
  return ['npx', 'react-native', 'spm', '--yes']
}

export function appBuildCommand(options: { project: string; scheme: string; simulator: string; derivedData: string }): string[] {
  return [
    'xcodebuild',
    '-project',
    options.project,
    '-scheme',
    options.scheme,
    '-configuration',
    'Release',
    '-sdk',
    'iphonesimulator',
    '-destination',
    `id=${options.simulator}`,
    '-derivedDataPath',
    options.derivedData,
    // Without this a Release build compiles every simulator architecture.
    'ONLY_ACTIVE_ARCH=YES',
    'build',
  ]
}

export function builtAppPath(derivedData: string, scheme: string): string {
  return join(derivedData, 'Build/Products/Release-iphonesimulator', `${scheme}.app`)
}

export function simulatorCommand(simulator: string, action: string, ...args: string[]): string[] {
  return ['xcrun', 'simctl', action, simulator, ...args]
}

export function gradleBuildCommand(abis: readonly string[]): string[] {
  // Not the daemon: it would outlive this project, a copy deleted when the row ends.
  return ['./gradlew', ':app:assembleRelease', `-PreactNativeArchitectures=${abis.join(',')}`, '--no-daemon', '--console=plain']
}

export function builtApkPath(androidDir: string): string {
  return join(androidDir, 'app/build/outputs/apk/release/app-release.apk')
}

export function applicationId(appBuildGradle: string): string {
  const match = appBuildGradle.match(/applicationId\s+["']([^"']+)["']/)
  if (!match) throw new Error('android/app/build.gradle declares no applicationId')
  return match[1]
}

export function adbCommand(device: string, ...args: string[]): string[] {
  return ['adb', '-s', device, ...args]
}

interface ConsumerApp {
  workDir: string
  appName: string
  context: { cwd: string; env: Record<string, string | undefined> }
  port: number
  report(): Promise<Record<string, unknown>>
  stop(): Promise<void>
}

async function prepareConsumerApp(options: {
  tarball: string
  appDir: string
  casesDir: string
  packageName: string
  workDir: string
}): Promise<ConsumerApp> {
  const { workDir } = options
  const built = new Set(['node_modules', 'build', 'Pods', '.gradle', '.cxx'])
  await cp(options.appDir, workDir, { recursive: true, filter: source => !built.has(basename(source)) })

  // Not the caller's TOOLCHAINS: it names the WebAssembly toolchain, and the app needs Xcode's own.
  const context = { cwd: workDir, env: { TOOLCHAINS: undefined } }
  await capture(['npm', 'install', '--no-audit', '--no-fund', options.tarball], context)
  const appName = (JSON.parse(await readFile(join(workDir, 'app.json'), 'utf8')) as { name: string }).name

  await cp(options.casesDir, join(workDir, CASES_DIR), { recursive: true })

  const reported = Promise.withResolvers<Report>()
  const server = await listen(async (request, response) => {
    reported.resolve((await readJson(request)) as Report)
    response.end('ok')
  })
  const port = server.port
  try {
    await writeFile(
      join(workDir, 'index.js'),
      reactNativeRunnerSource({ packageName: options.packageName, appName, reportUrl: `http://127.0.0.1:${port}/` }),
    )
  } catch (error) {
    // Left open, the server keeps the process alive after the row has failed.
    await server.close()
    throw error
  }
  return {
    workDir,
    appName,
    context,
    port,
    async report() {
      const timeout = setTimeout(
        () => reported.reject(new Error(`the React Native consumer reported nothing in ${REPORT_TIMEOUT_MS / 1000} s`)),
        REPORT_TIMEOUT_MS,
      )
      const report = await reported.promise.finally(() => clearTimeout(timeout))
      if (!report.results) throw new Error(`the React Native consumer failed before it had results:\n${report.error}`)
      return report.results
    },
    stop: () => server.close(),
  }
}

export async function runReactNativeConsumer(options: {
  tarball: string
  appDir: string
  casesDir: string
  packageName: string
  simulator: string
  workDir: string
}): Promise<Record<string, unknown>> {
  const { simulator } = options
  const app = await prepareConsumerApp(options)
  const { workDir, context } = app
  try {
    const project = (await readdir(join(workDir, 'ios'))).find(entry => entry.endsWith('.xcodeproj'))
    if (!project) throw new Error(`${options.appDir} has no Xcode project in ios/`)

    await run(spmSetupCommand(), context)
    const derivedData = join(workDir, 'ios/build')
    await run(appBuildCommand({ project: join('ios', project), scheme: app.appName, simulator, derivedData }), context)

    const built = builtAppPath(derivedData, app.appName)
    const bundleId = (await capture(['plutil', '-extract', 'CFBundleIdentifier', 'raw', join(built, 'Info.plist')], context)).trim()
    await capture(simulatorCommand(simulator, 'install', built), context)
    try {
      await capture(simulatorCommand(simulator, 'launch', bundleId), context)
      return await app.report()
    } finally {
      await capture(simulatorCommand(simulator, 'uninstall', bundleId), context)
    }
  } finally {
    await app.stop()
  }
}

export async function runReactNativeAndroidConsumer(options: {
  tarball: string
  appDir: string
  casesDir: string
  packageName: string
  device: string
  abis: readonly string[]
  workDir: string
}): Promise<Record<string, unknown>> {
  const { device } = options
  const app = await prepareConsumerApp(options)
  const { context } = app
  const androidDir = join(app.workDir, 'android')
  const gradle = { cwd: androidDir, env: context.env }
  try {
    await run(gradleBuildCommand(options.abis), gradle)
    const id = applicationId(await readFile(join(androidDir, 'app/build.gradle'), 'utf8'))
    await capture(adbCommand(device, 'install', '-r', builtApkPath(androidDir)), gradle)
    try {
      await capture(adbCommand(device, 'reverse', `tcp:${app.port}`, `tcp:${app.port}`), gradle)
      await capture(adbCommand(device, 'shell', 'monkey', '-p', id, '-c', 'android.intent.category.LAUNCHER', '1'), gradle)
      return await app.report()
    } finally {
      await capture(adbCommand(device, 'reverse', '--remove', `tcp:${app.port}`), gradle).catch(() => undefined)
      await capture(adbCommand(device, 'uninstall', id), gradle)
    }
  } finally {
    await app.stop()
  }
}
