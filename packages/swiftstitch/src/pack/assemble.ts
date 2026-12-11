import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import type { AndroidAbi, PackConfig, Target } from './config'
import {
  BROWSER_ENTRY_FILE,
  NITRO_ANDROID_MANIFEST,
  NITRO_ANDROID_SOURCE_DIR,
  NITRO_ANDROID_STAGED_SOURCE_DIR,
  NITRO_SOURCE_PATHS,
  PACK_RECORD_FILE,
  WASM_CHECKS_FILE,
  WASM_DIR,
  browserEntrySource,
  composePackageJson,
  nitroAndroidAdapterSource,
  nitroAndroidCMakeSource,
  nitroAndroidGradlePropertiesSource,
  nitroAndroidGradleSource,
  nitroAndroidPackagePath,
  nitroAndroidPackageSource,
  nitroPackageManifestSource,
  nodeEntrySource,
  nodeEntryTypes,
  podspecSource,
  swiftPackageDir,
  wasmFileName,
  type NitroPackage,
  type PackageToJsManifest,
} from './manifest'

export interface AndroidArtifacts {
  abi: AndroidAbi
  /** The product library first, then each Swift runtime library it needs. */
  libraries: string[]
  /** The C++ header the Swift compiler wrote for the product. */
  header: string
}

export interface AssembleInput {
  config: PackConfig
  targets: readonly Target[]
  packageDir: string
  /** The directory PackageToJS wrote its JavaScript package into. */
  wasmOutputDir: string
  stageDir: string
  toolchain: string
  /** The Swift SDK id SwiftPM built the module with. */
  wasmSdk: string
  /** What `wasm-opt --version` printed, when PackageToJS had a `wasm-opt` to run. */
  wasmOpt?: string
  android?: AndroidArtifacts[]
  nitro?: NitroPackage
  /** With both the Nitro and the Android target: the names of the module's Android half, and the Swift toolchain's C++ shim headers. */
  nitroAndroid?: { cxxLibName: string; namespace: string[]; cxxNamespace: string[]; swiftToCxxDir: string }
}

/** The quality a static host compresses at once, ahead of time. Not a faster one: this is the size a download can reach. */
const BROTLI_QUALITY = 11

async function brotliBytes(file: string): Promise<number> {
  const data = await readFile(file)
  const compressed = await promisify(brotliCompress)(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  })
  return compressed.length
}

export interface PackRecord {
  name: string
  version: string
  toolchain: string
  targets: {
    wasm: {
      product: string
      /** The Swift SDK id the module was built with; an Embedded Swift build is told from a full one by it. */
      sdk: string
      file: string
      bytes: number
      brotli: { quality: number; bytes: number }
      /** The `wasm-opt` that stripped and optimized the module; `null` when the module is as the linker wrote it. */
      wasmOpt: string | null
      /** Whether the entries check integer arguments, with the package's `wasm-checks.js`. */
      integerChecks: boolean
    }
    swiftpm?: { product: string; dir: string }
    android?: {
      product: string
      minSdk: number
      header: string
      abis: Record<string, { file: string; bytes: number }[]>
    }
    nitro?: { moduleName: string; target: string; version: string; android?: { cxxLibName: string; namespace: string } }
  }
}

export async function assemblePackage(input: AssembleInput): Promise<PackRecord> {
  const { config, targets, packageDir, wasmOutputDir, stageDir } = input
  await mkdir(stageDir, { recursive: true })

  const packageToJs = JSON.parse(await readFile(join(wasmOutputDir, 'package.json'), 'utf8')) as PackageToJsManifest
  const wasmFile = `${WASM_DIR}/${wasmFileName(config, packageToJs)}`

  // PackageToJS's own package.json marks the tree private at version 0.0.0; nested, it would shadow ours.
  const skipped = new Set([join(wasmOutputDir, 'package.json'), join(wasmOutputDir, 'node_modules')])
  await cp(wasmOutputDir, join(stageDir, WASM_DIR), { recursive: true, filter: source => !skipped.has(source) })
  const integerChecks = existsSync(join(packageDir, WASM_CHECKS_FILE))
  await writeFile(join(stageDir, 'node.js'), nodeEntrySource({ integerChecks }))
  await writeFile(join(stageDir, 'node.d.ts'), nodeEntryTypes())
  if (integerChecks) {
    await cp(join(packageDir, WASM_CHECKS_FILE), join(stageDir, WASM_CHECKS_FILE))
    await writeFile(join(stageDir, BROWSER_ENTRY_FILE), browserEntrySource())
  }

  const record: PackRecord = {
    name: config.name,
    version: config.version,
    toolchain: input.toolchain,
    targets: {
      wasm: {
        product: config.wasm.product,
        sdk: input.wasmSdk,
        file: wasmFile,
        bytes: (await stat(join(stageDir, wasmFile))).size,
        brotli: { quality: BROTLI_QUALITY, bytes: await brotliBytes(join(stageDir, wasmFile)) },
        wasmOpt: input.wasmOpt ?? null,
        integerChecks,
      },
    },
  }

  if (targets.includes('swiftpm') && config.swiftpm) {
    // Not at the root: React Native reads a root Package.swift as the one it links.
    const dir = swiftPackageDir(config)
    await mkdir(join(stageDir, dir), { recursive: true })
    await cp(join(packageDir, 'Package.swift'), join(stageDir, dir, 'Package.swift'))
    if (existsSync(join(packageDir, 'Package.resolved'))) {
      await cp(join(packageDir, 'Package.resolved'), join(stageDir, dir, 'Package.resolved'))
    }
    await cp(join(packageDir, 'Sources'), join(stageDir, dir, 'Sources'), { recursive: true })
    record.targets.swiftpm = { product: config.swiftpm.product, dir }
  }

  if (targets.includes('nitro') && config.nitro) {
    if (!input.nitro) throw new Error('nitro was selected but no Nitro module was described')
    for (const path of NITRO_SOURCE_PATHS) {
      if (!existsSync(join(packageDir, path))) throw new Error(`the nitro target needs ${path} in ${packageDir}`)
      await cp(join(packageDir, path), join(stageDir, path), { recursive: true })
    }
    const { moduleName, version } = input.nitro
    await writeFile(
      join(stageDir, 'Package.swift'),
      nitroPackageManifestSource({ moduleName, target: config.nitro.target, swiftPackageDir: swiftPackageDir(config) }),
    )
    await writeFile(join(stageDir, `${moduleName}.podspec`), podspecSource(moduleName))
    record.targets.nitro = { moduleName, target: config.nitro.target, version }
  }

  if (targets.includes('android') && config.android) {
    if (!input.android?.length) throw new Error('android was selected but no Android artifacts were built')
    const headerName = basename(input.android[0].header)
    await mkdir(join(stageDir, 'android/include'), { recursive: true })
    await cp(input.android[0].header, join(stageDir, 'android/include', headerName))
    for (const dir of config.android.include ?? []) {
      await cp(join(packageDir, dir), join(stageDir, 'android/include'), { recursive: true })
    }

    const abis: Record<string, { file: string; bytes: number }[]> = {}
    for (const artifacts of input.android) {
      const abiDir = join(stageDir, 'android', artifacts.abi)
      await mkdir(abiDir, { recursive: true })
      abis[artifacts.abi] = []
      for (const library of artifacts.libraries) {
        const name = basename(library)
        await cp(library, join(abiDir, name))
        abis[artifacts.abi].push({ file: name, bytes: (await stat(library)).size })
      }
    }
    record.targets.android = {
      product: config.android.product,
      minSdk: config.android.minSdk,
      header: `android/include/${headerName}`,
      abis,
    }
  }

  if (input.nitroAndroid && record.targets.nitro && record.targets.android && config.android && input.android?.length) {
    const sourceDir = join(packageDir, NITRO_ANDROID_SOURCE_DIR)
    const sources = (await readdir(sourceDir)).filter(file => /\.(cpp|hpp|h)$/.test(file)).sort()
    const module = {
      ...input.nitroAndroid,
      sources,
      abis: input.android.map(artifacts => artifacts.abi),
      libraries: input.android[0].libraries.map(library => basename(library)),
      minSdk: config.android.minSdk,
    }
    await mkdir(join(stageDir, NITRO_ANDROID_STAGED_SOURCE_DIR), { recursive: true })
    for (const file of sources) await cp(join(sourceDir, file), join(stageDir, NITRO_ANDROID_STAGED_SOURCE_DIR, file))
    await writeFile(join(stageDir, NITRO_ANDROID_STAGED_SOURCE_DIR, 'cpp-adapter.cpp'), nitroAndroidAdapterSource(module, record.targets.nitro.moduleName))
    await writeFile(join(stageDir, 'android/CMakeLists.txt'), nitroAndroidCMakeSource(module))
    await writeFile(join(stageDir, 'android/build.gradle'), nitroAndroidGradleSource(module))
    await writeFile(join(stageDir, 'android/gradle.properties'), nitroAndroidGradlePropertiesSource(module))
    await writeFile(join(stageDir, 'android/src/main/AndroidManifest.xml'), NITRO_ANDROID_MANIFEST)
    const packagePath = join(stageDir, nitroAndroidPackagePath(module))
    await mkdir(join(packagePath, '..'), { recursive: true })
    await writeFile(packagePath, nitroAndroidPackageSource(module))
    // The header the Swift compiler writes includes these two from the toolchain; an app that builds the module has none.
    await cp(input.nitroAndroid.swiftToCxxDir, join(stageDir, 'android/include/swiftToCxx'), {
      recursive: true,
      filter: source => !source.endsWith('.json'),
    })
    record.targets.nitro.android = { cxxLibName: module.cxxLibName, namespace: `com.margelo.nitro.${module.namespace.join('.')}` }
  }

  await writeFile(join(stageDir, PACK_RECORD_FILE), JSON.stringify(record, null, 2) + '\n')
  await writeFile(
    join(stageDir, 'package.json'),
    JSON.stringify(composePackageJson(config, packageToJs, targets, input.nitro, { integerChecks }), null, 2) + '\n',
  )
  return record
}
