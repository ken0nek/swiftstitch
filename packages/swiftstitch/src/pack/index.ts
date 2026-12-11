import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { capture, run } from '../run'
import { buildAndroid } from './android'
import { assemblePackage, type PackRecord } from './assemble'
import { derivedSdkId, findWasmOpt, installedSdks, wasmBuildCommand, wasmOptNotice, wasmOutputDir } from './builders'
import { readConfig, selectTargets } from './config'
import { NITRO_ANDROID_SOURCE_DIR } from './manifest'
import { readAndroidNames, readModuleName, resolveNitrogen, runNitrogen } from './nitro'

export interface PackOptions {
  packageDir: string
  outDir: string
  experimental: boolean
  wasmSdk?: string
  androidSdk?: string
}

export interface PackResult {
  tarball: string
  record: PackRecord
}

/**
 * Builds each selected target of the Swift package in `packageDir` and writes
 * one npm tarball into `outDir`.
 */
export async function runPack(options: PackOptions): Promise<PackResult> {
  const packageDir = resolve(options.packageDir)
  const outDir = resolve(options.outDir)
  const config = await readConfig(packageDir)
  const { targets, skipped } = selectTargets(config, { experimental: options.experimental })
  for (const { target, reason } of skipped) console.log(`swiftstitch pack: ${target} skipped (${reason})`)

  const toolchain = (await capture(['swift', '--version'], { cwd: packageDir })).split('\n')[0]
  const installed = installedSdks(await capture(['swift', 'sdk', 'list'], { cwd: packageDir }))
  const wasmSdk = options.wasmSdk ?? derivedSdkId({ toolchain, platform: 'wasm', installed })
  const androidSdk = targets.includes('android')
    ? (options.androidSdk ?? derivedSdkId({ toolchain, platform: 'android', installed }))
    : undefined

  const wasmOptPath = findWasmOpt(process.env)
  const wasmOpt = wasmOptPath && (await capture([wasmOptPath, '--version'], { cwd: packageDir })).trim()
  await run(wasmBuildCommand({ product: config.wasm.product, sdk: wasmSdk }), { cwd: packageDir })
  if (!wasmOpt) console.log(wasmOptNotice())
  const android = androidSdk ? await buildAndroid({ config, sdk: androidSdk, packageDir }) : undefined

  const nitrogen = targets.includes('nitro') ? resolveNitrogen() : undefined
  const nitro = nitrogen && { moduleName: await readModuleName(packageDir), version: nitrogen.version }

  // The module has an Android half when the package holds the C++ classes Nitro calls there.
  const nitroAndroid =
    nitro && android && existsSync(join(packageDir, NITRO_ANDROID_SOURCE_DIR))
      ? {
          ...(await readAndroidNames(packageDir)),
          swiftToCxxDir: join(JSON.parse(await capture(['swift', '-print-target-info'], { cwd: packageDir })).paths.runtimeResourcePath, 'swiftToCxx'),
        }
      : undefined

  const stageDir = await mkdtemp(join(tmpdir(), 'swiftstitch-pack-'))
  try {
    const record = await assemblePackage({
      config,
      targets,
      packageDir,
      wasmOutputDir: wasmOutputDir(packageDir),
      stageDir,
      toolchain,
      wasmSdk,
      wasmOpt,
      android,
      nitro,
      nitroAndroid,
    })
    if (nitrogen) await runNitrogen(stageDir, nitrogen)
    await mkdir(outDir, { recursive: true })
    const packed = JSON.parse(await capture(['npm', 'pack', '--json', '--pack-destination', outDir], { cwd: stageDir }))
    return { tarball: join(outDir, packed[0].filename), record }
  } finally {
    await rm(stageDir, { recursive: true, force: true })
  }
}
