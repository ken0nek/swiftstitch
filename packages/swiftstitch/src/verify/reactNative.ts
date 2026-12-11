import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { capture, run } from '../run'

export const REACT_NATIVE_RUNTIME = 'react-native-ios'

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
  const { run } = require('./cases.mjs')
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
    // Release builds every architecture of the simulator unless told otherwise.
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

/**
 * Installs the tarball in a copy of the React Native app, builds it for the
 * simulator, runs the case file under Hermes and returns what it reported.
 */
export async function runReactNativeConsumer(options: {
  tarball: string
  /** A React Native app with an `ios/` project and no entry file; `verify` writes the entry. */
  appDir: string
  casesFile: string
  packageName: string
  simulator: string
  workDir: string
}): Promise<Record<string, unknown>> {
  const { workDir, simulator } = options
  const built = new Set(['node_modules', 'build', 'Pods'])
  await cp(options.appDir, workDir, { recursive: true, filter: source => !built.has(basename(source)) })

  // The app builds with Xcode's own toolchain, whichever one built the Wasm.
  const context = { cwd: workDir, env: { TOOLCHAINS: undefined } }
  await capture(['npm', 'install', '--no-audit', '--no-fund', options.tarball], context)

  const appName = (JSON.parse(await readFile(join(workDir, 'app.json'), 'utf8')) as { name: string }).name
  const project = (await readdir(join(workDir, 'ios'))).find(entry => entry.endsWith('.xcodeproj'))
  if (!project) throw new Error(`${options.appDir} has no Xcode project in ios/`)

  const reported = Promise.withResolvers<Report>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      reported.resolve((await request.json()) as Report)
      return new Response('ok')
    },
  })

  try {
    await cp(options.casesFile, join(workDir, 'cases.mjs'))
    await writeFile(
      join(workDir, 'index.js'),
      reactNativeRunnerSource({ packageName: options.packageName, appName, reportUrl: `http://127.0.0.1:${server.port}/` }),
    )

    await run(spmSetupCommand(), context)
    const derivedData = join(workDir, 'ios/build')
    await run(appBuildCommand({ project: join('ios', project), scheme: appName, simulator, derivedData }), context)

    const app = builtAppPath(derivedData, appName)
    const bundleId = (await capture(['plutil', '-extract', 'CFBundleIdentifier', 'raw', join(app, 'Info.plist')], context)).trim()
    await capture(simulatorCommand(simulator, 'install', app), context)
    try {
      await capture(simulatorCommand(simulator, 'launch', bundleId), context)
      const timeout = setTimeout(
        () => reported.reject(new Error(`the React Native consumer reported nothing in ${REPORT_TIMEOUT_MS / 1000} s`)),
        REPORT_TIMEOUT_MS,
      )
      const report = await reported.promise.finally(() => clearTimeout(timeout))
      if (!report.results) throw new Error(`the React Native consumer failed before it had results:\n${report.error}`)
      return report.results
    } finally {
      await capture(simulatorCommand(simulator, 'uninstall', bundleId), context)
    }
  } finally {
    server.stop(true)
  }
}
