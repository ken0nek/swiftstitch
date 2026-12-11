import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ndkBin, ndkSysrootLibDir } from '../pack/android'
import type { PackRecord } from '../pack/assemble'
import { androidTriple, type AndroidAbi } from '../pack/config'
import { PACK_RECORD_FILE } from '../pack/manifest'
import { capture } from '../run'
import { BROWSER_RUNTIME, NO_BROWSER_NOTE, findBrowser, runBrowserConsumer } from './browser'
import { compareResults, passed, type CaseResult, type ExpectedTable, type Runtime } from './compare'
import { macOSFloor, nodeRunnerSource, parseReport, swiftpmManifestSource, swiftpmRunCommand } from './consumers'
import { REACT_NATIVE_ANDROID_RUNTIME, REACT_NATIVE_RUNTIME, runReactNativeAndroidConsumer, runReactNativeConsumer } from './reactNative'

export interface VerifyOptions {
  tarball: string
  /** The Swift package whose `verify/` directory holds the case files and `expected.json`. */
  packageDir: string
  experimental: boolean
  /** An `adb` serial. With it, the Android consumer runs on that device instead of only linking. */
  device?: string
  /** A simulator UDID. With it and `reactNativeApp`, the React Native consumer is built and run there. */
  simulator?: string
  /** The React Native app that hosts the package; `verify` works on a copy. */
  reactNativeApp?: string
  /** Keep the consumer projects after the run, and print where they are. */
  keep?: boolean
}

export type RuntimeResult =
  | { runtime: Runtime; status: 'ok' | 'failed'; cases: CaseResult[] }
  | { runtime: Runtime; status: 'linked' | 'skipped'; note: string }
  | { runtime: Runtime; status: 'failed'; error: string }

/**
 * Runs one runtime's consumer and adds its row. A consumer that throws
 * becomes that runtime's failed row, so the rows already judged are kept.
 */
export async function settle(results: RuntimeResult[], runtime: Runtime, consumer: () => Promise<RuntimeResult>): Promise<void> {
  try {
    results.push(await consumer())
  } catch (error) {
    results.push({ runtime, status: 'failed', error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * Installs the tarball in clean consumer projects outside the package, runs
 * the package's case files on each runtime it carries, and compares every
 * result with `verify/expected.json`.
 */
export async function runVerify(options: VerifyOptions): Promise<RuntimeResult[]> {
  const tarball = resolve(options.tarball)
  const casesDir = join(resolve(options.packageDir), 'verify')
  const expected = JSON.parse(await readFile(join(casesDir, 'expected.json'), 'utf8')) as ExpectedTable

  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-verify-'))
  try {
    const nodeDir = join(root, 'node')
    await mkdir(nodeDir)
    await writeFile(join(nodeDir, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }))
    await capture(['npm', 'install', '--no-audit', '--no-fund', tarball], { cwd: nodeDir })

    const installed = JSON.parse(await readFile(join(nodeDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    const packageName = Object.keys(installed.dependencies)[0]
    const installedDir = join(nodeDir, 'node_modules', packageName)
    const record = JSON.parse(await readFile(join(installedDir, PACK_RECORD_FILE), 'utf8')) as PackRecord

    const results: RuntimeResult[] = []
    const judge = (runtime: Runtime, report: Record<string, unknown>): RuntimeResult => {
      const cases = compareResults(expected, report, runtime)
      return { runtime, status: passed(cases) ? 'ok' : 'failed', cases }
    }

    await cp(join(casesDir, 'cases.mjs'), join(nodeDir, 'cases.mjs'))
    await settle(results, 'node', async () => {
      await writeFile(join(nodeDir, 'run.mjs'), nodeRunnerSource(packageName))
      return judge('node', parseReport(await capture(['node', 'run.mjs'], { cwd: nodeDir })))
    })

    await settle(results, BROWSER_RUNTIME, async () => {
      const browser = findBrowser(process.env)
      if (!browser) return { runtime: BROWSER_RUNTIME, status: 'skipped', note: NO_BROWSER_NOTE }
      return judge(BROWSER_RUNTIME, await runBrowserConsumer({ consumerDir: nodeDir, packageName, browser }))
    })

    const swiftpm = record.targets.swiftpm
    if (swiftpm) {
      await settle(results, 'swiftpm', async () => {
        const swiftDir = join(root, 'swiftpm')
        await mkdir(join(swiftDir, 'Sources/Consumer'), { recursive: true })
        const swiftPackageDir = join(installedDir, swiftpm.dir)
        const toolsVersion = (await readFile(join(swiftPackageDir, 'Package.swift'), 'utf8')).match(
          /swift-tools-version:\s*([\d.]+)/,
        )
        await writeFile(
          join(swiftDir, 'Package.swift'),
          swiftpmManifestSource({
            toolsVersion: toolsVersion?.[1] ?? '6.0',
            installedPackageDir: swiftPackageDir,
            product: swiftpm.product,
            macOSFloor: macOSFloor(await capture(['swift', 'package', 'dump-package'], { cwd: swiftPackageDir })),
          }),
        )
        await cp(join(casesDir, 'swiftpm/main.swift'), join(swiftDir, 'Sources/Consumer/main.swift'))
        return judge('swiftpm', parseReport(await capture(swiftpmRunCommand(), { cwd: swiftDir })))
      })
    }

    if (record.targets.android) {
      for (const abi of Object.keys(record.targets.android.abis) as AndroidAbi[]) {
        const runtime: Runtime = `android-${abi.split('-')[0]}`
        if (!options.experimental) {
          results.push({ runtime, status: 'skipped', note: 'experimental: pass --experimental to check it' })
          continue
        }
        await settle(results, runtime, async () => {
          const androidDir = join(root, runtime)
          await mkdir(androidDir)
          const output = await runAndroidConsumer({
            abi,
            record,
            installedDir,
            source: join(casesDir, 'android/main.cpp'),
            workDir: androidDir,
            device: options.device,
          })
          return output === undefined
            ? { runtime, status: 'linked', note: 'linked against the packed library; pass --device <serial> to run it' }
            : judge(runtime, parseReport(output))
        })
      }
    }

    if (record.targets.nitro) {
      if (!options.experimental) {
        results.push({ runtime: REACT_NATIVE_RUNTIME, status: 'skipped', note: 'experimental: pass --experimental to check it' })
      } else if (!options.simulator || !options.reactNativeApp) {
        results.push({
          runtime: REACT_NATIVE_RUNTIME,
          status: 'skipped',
          note: 'pass --simulator <udid> and --react-native-app <dir> to build and run it',
        })
      } else {
        const { simulator, reactNativeApp } = options
        await settle(results, REACT_NATIVE_RUNTIME, async () =>
          judge(
            REACT_NATIVE_RUNTIME,
            await runReactNativeConsumer({
              tarball,
              appDir: resolve(reactNativeApp),
              casesFile: join(casesDir, 'cases.mjs'),
              packageName,
              simulator,
              workDir: join(root, REACT_NATIVE_RUNTIME),
            }),
          ),
        )
      }
    }
    if (record.targets.nitro?.android && record.targets.android) {
      const abis = Object.keys(record.targets.android.abis)
      if (!options.experimental) {
        results.push({ runtime: REACT_NATIVE_ANDROID_RUNTIME, status: 'skipped', note: 'experimental: pass --experimental to check it' })
      } else if (!options.device || !options.reactNativeApp) {
        results.push({
          runtime: REACT_NATIVE_ANDROID_RUNTIME,
          status: 'skipped',
          note: 'pass --device <serial> and --react-native-app <dir> to build and run it',
        })
      } else {
        const { device, reactNativeApp } = options
        await settle(results, REACT_NATIVE_ANDROID_RUNTIME, async () =>
          judge(
            REACT_NATIVE_ANDROID_RUNTIME,
            await runReactNativeAndroidConsumer({
              tarball,
              appDir: resolve(reactNativeApp),
              casesFile: join(casesDir, 'cases.mjs'),
              packageName,
              device,
              abis,
              workDir: join(root, REACT_NATIVE_ANDROID_RUNTIME),
            }),
          ),
        )
      }
    }
    return results
  } finally {
    if (options.keep) console.log(`swiftstitch verify: consumers kept in ${root}`)
    else await rm(root, { recursive: true, force: true })
  }
}

async function runAndroidConsumer(options: {
  abi: AndroidAbi
  record: PackRecord
  installedDir: string
  source: string
  workDir: string
  device?: string
}): Promise<string | undefined> {
  const android = options.record.targets.android!
  const bin = await ndkBin()
  const libDir = join(options.installedDir, 'android', options.abi)
  const targetInfo = JSON.parse(await capture(['swift', '-print-target-info'], { cwd: options.workDir }))
  const executable = join(options.workDir, 'consumer')

  await capture(
    [
      join(bin, 'clang++'),
      `--target=${androidTriple(options.abi, android.minSdk).replace('-unknown', '')}`,
      '-std=c++20',
      '-Wno-availability',
      '-I',
      join(options.installedDir, 'android/include'),
      '-I',
      targetInfo.paths.runtimeResourcePath,
      options.source,
      '-L',
      libDir,
      `-l${android.product}`,
      ...swiftRuntimeLinkFlags(android.abis[options.abi].map(library => library.file)),
      '-o',
      executable,
    ],
    { cwd: options.workDir },
  )
  if (!options.device) return undefined

  const adb = ['adb', '-s', options.device]
  const remote = '/data/local/tmp/swiftstitch-verify'
  const libcxx = join(ndkSysrootLibDir(bin, options.abi), 'libc++_shared.so')
  await capture([...adb, 'shell', `rm -rf ${remote} && mkdir -p ${remote}`], { cwd: options.workDir })
  for (const file of [executable, libcxx, ...android.abis[options.abi].map(library => join(libDir, library.file))]) {
    if (!existsSync(file)) throw new Error(`missing ${file}`)
    await capture([...adb, 'push', file, `${remote}/`], { cwd: options.workDir })
  }
  try {
    return await capture([...adb, 'shell', `cd ${remote} && LD_LIBRARY_PATH=. ./consumer`], { cwd: options.workDir })
  } finally {
    await capture([...adb, 'shell', `rm -rf ${remote}`], { cwd: options.workDir })
  }
}

/**
 * A C++ caller that holds a `swift::Array` or a `swift::Optional` references
 * the Swift standard library itself, so it links the packed copy too.
 */
export function swiftRuntimeLinkFlags(packedLibraries: readonly string[]): string[] {
  return packedLibraries.includes('libswiftCore.so') ? ['-lswiftCore'] : []
}

const RUNTIME_WIDTH = 16

export function formatResults(results: readonly RuntimeResult[]): string {
  const lines: string[] = []
  for (const result of results) {
    if ('note' in result) {
      lines.push(`${result.runtime.padEnd(RUNTIME_WIDTH)} ${result.status === 'linked' ? 'ok (linked)' : 'skipped'}  ${result.note}`)
      continue
    }
    if ('error' in result) {
      lines.push(`${result.runtime.padEnd(RUNTIME_WIDTH)} failed  the consumer did not report`)
      for (const line of result.error.trimEnd().split('\n')) lines.push(`  ${line}`)
      continue
    }
    const ok = result.cases.filter(row => row.status === 'ok').length
    lines.push(`${result.runtime.padEnd(RUNTIME_WIDTH)} ${result.status}  ${ok}/${result.cases.length} cases`)
    for (const row of result.cases) {
      if (row.status === 'mismatch') {
        lines.push(`  ${row.name}: expected ${JSON.stringify(row.expected)}, got ${JSON.stringify(row.actual)}`)
      } else if (row.status === 'missing') {
        lines.push(`  ${row.name}: not reported, expected ${JSON.stringify(row.expected)}`)
      } else if (row.status === 'unexpected') {
        lines.push(`  ${row.name}: reported ${JSON.stringify(row.actual)}, no expected value for this runtime`)
      }
    }
  }
  return lines.join('\n')
}

export function verified(results: readonly RuntimeResult[]): boolean {
  return results.every(result => result.status !== 'failed')
}
