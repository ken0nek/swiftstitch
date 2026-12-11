import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AndroidAbi, PackConfig, Target } from './config'
import {
  NITRO_SOURCE_PATHS,
  PACK_RECORD_FILE,
  WASM_DIR,
  composePackageJson,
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
  android?: AndroidArtifacts[]
  nitro?: NitroPackage
}

export interface PackRecord {
  name: string
  version: string
  toolchain: string
  targets: {
    wasm: { product: string; file: string; bytes: number }
    swiftpm?: { product: string; dir: string }
    android?: {
      product: string
      minSdk: number
      header: string
      abis: Record<string, { file: string; bytes: number }[]>
    }
    nitro?: { moduleName: string; target: string; version: string }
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
  await writeFile(join(stageDir, 'node.js'), nodeEntrySource())
  await writeFile(join(stageDir, 'node.d.ts'), nodeEntryTypes())

  const record: PackRecord = {
    name: config.name,
    version: config.version,
    toolchain: input.toolchain,
    targets: {
      wasm: { product: config.wasm.product, file: wasmFile, bytes: (await stat(join(stageDir, wasmFile))).size },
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

  await writeFile(join(stageDir, PACK_RECORD_FILE), JSON.stringify(record, null, 2) + '\n')
  await writeFile(
    join(stageDir, 'package.json'),
    JSON.stringify(composePackageJson(config, packageToJs, targets, input.nitro), null, 2) + '\n',
  )
  return record
}
