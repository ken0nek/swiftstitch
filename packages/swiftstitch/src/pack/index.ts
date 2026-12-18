import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { STARTER } from '../init.ts'
import { capture, run } from '../run.ts'
import { buildAndroid } from './android.ts'
import { assemblePackage, type PackRecord } from './assemble.ts'
import { dependenciesCommand, derivedSdkId, findWasmOpt, installedSdks, manifestCommand, wasmBuildCommand, wasmOptNotice, wasmOutputDir, wasmScratchPath } from './builders.ts'
import { readIntegerChecks, uncheckedNotice } from './checks.ts'
import { readConfig, selectTargets } from './config.ts'
import { authorLicenses, leftOutNotice, licenseField, missingLicensesNotice, namedDependenciesNotice, noLicenseNotice, readmes, thirdPartyLicenses, unusedDependencies, type Dependency } from './licenses.ts'
import { NITRO_ANDROID_SOURCE_DIR, sourceNotice } from './manifest.ts'
import { readAndroidNames, readModuleName, resolveNitrogen, runNitrogen } from './nitro.ts'
import { refusePaths } from './paths.ts'
import { recordPack } from './stamp.ts'

export interface PackOptions {
  packageDir: string
  outDir: string
  experimental: boolean
  wasmSdk?: string
  androidSdk?: string
  /** Measure the module's size after Brotli, which takes over a second for each MB. */
  brotli?: boolean
}

export interface PackResult {
  tarball: string
  record: PackRecord
}

/** Builds each selected target of the Swift package and writes one npm tarball into `outDir`. */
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
  await run(wasmBuildCommand({ product: config.wasm.product, sdk: wasmSdk, packageDir }), { cwd: packageDir })
  await recordPack(packageDir)
  if (!wasmOpt) console.log(wasmOptNotice())
  const integerChecks = await readIntegerChecks(packageDir)
  if (integerChecks.unchecked.length > 0) console.log(uncheckedNotice(integerChecks.unchecked))
  if (integerChecks.functions?.includes(STARTER)) {
    console.log(`swiftstitch pack: the package exports ${STARTER}, the function \`init\` wrote for its starter case. Delete it from the facade and from verify/ when a case of your own is there.`)
  }
  const android = androidSdk ? await buildAndroid({ config, sdk: androidSdk, packageDir }) : undefined

  const nitrogen = targets.includes('nitro') ? resolveNitrogen() : undefined
  const nitro = nitrogen && { moduleName: await readModuleName(packageDir), version: nitrogen.version }

  const swiftResources = android && (JSON.parse(await capture(['swift', '-print-target-info'], { cwd: packageDir })).paths.runtimeResourcePath as string)
  const nitroAndroid =
    nitro && swiftResources && existsSync(join(packageDir, NITRO_ANDROID_SOURCE_DIR))
      ? { ...(await readAndroidNames(packageDir)), swiftToCxxDir: join(swiftResources, 'swiftToCxx') }
      : undefined

  const graph = JSON.parse(await capture(dependenciesCommand(packageDir), { cwd: packageDir })) as Dependency
  const packed = targets.map(target => (target === 'nitro' ? config.nitro!.target : config[target]!.product))
  const manifestScratch = await mkdtemp(join(tmpdir(), 'swiftstitch-manifests-'))
  const unused = await unusedDependencies(graph, packed, dependency => {
    const own = dependency === graph
    return capture(manifestCommand(own ? wasmScratchPath(packageDir) : manifestScratch), { cwd: own ? packageDir : dependency.path }).then(JSON.parse)
  }).finally(() => rm(manifestScratch, { recursive: true, force: true }))
  const thirdParty = await thirdPartyLicenses(graph.dependencies, swiftResources && join(swiftResources, '../../share/swift/LICENSE.txt'), unused)
  const author = await authorLicenses(packageDir)
  console.log(sourceNotice(config))
  // Not for every configured license: `MIT` with no text beside it still does not say the terms.
  if (author.length === 0 && config.license !== 'UNLICENSED') console.log(noLicenseNotice(packageDir))
  if (thirdParty.named.length > 0) console.log(namedDependenciesNotice(thirdParty.named))
  if (thirdParty.leftOut.length > 0) console.log(leftOutNotice(thirdParty.leftOut))
  if (thirdParty.missing.length > 0) console.log(missingLicensesNotice(thirdParty.missing))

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
      brotli: options.brotli,
      integerChecks,
      readmes: await readmes(packageDir),
      licenses: { author, field: licenseField(author, config.license), thirdParty: thirdParty.text },
      android,
      nitro,
      nitroAndroid,
    })
    if (nitrogen) await runNitrogen(stageDir, nitrogen)
    await refusePaths(stageDir)
    await mkdir(outDir, { recursive: true })
    const packed = JSON.parse(await capture(['npm', 'pack', '--json', '--pack-destination', outDir], { cwd: stageDir }))
    return { tarball: join(outDir, packed[0].filename), record }
  } finally {
    await rm(stageDir, { recursive: true, force: true })
  }
}
