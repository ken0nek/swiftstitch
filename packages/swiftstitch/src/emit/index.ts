import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { readConfig, type PackConfig } from '../pack/config'
import { WASM_CHECKS_FILE } from '../pack/manifest'
import { readAndroidNames, readModuleName } from '../pack/nitro'
import { androidFacadeSource, androidNeedsSupport, androidOmissions, androidSupportHeaderSource, androidSupportSource } from './android'
import { androidHybridClassName, androidHybridHeaderSource, androidHybridSource } from './androidHybrid'
import { buildModel } from './model'
import { hybridClassName, hybridSwiftSource, nitroSpecSource, reactNativeEntrySource } from './nitro'
import { readSkeleton } from './skeleton'
import { wasmChecksSource } from './wasm'

export interface EmittedFile {
  /** Relative to the Swift package. */
  path: string
  contents: string
  /** What the file leaves out of the facade, for `emit` to say when it writes it. */
  notes?: string[]
}

/** What `nitro.json` names that the C++ classes for Android are written under. */
export interface NitroNames {
  cxxNamespace: string[]
  /** `apple.moduleName`: nitrogen's C++ headers are included from a directory of this name on every platform. */
  moduleName: string
}

/** Where the package keeps the C++ class of each HybridObject for Android, beside `apple/`. */
export const ANDROID_HYBRID_DIR = 'android'

/** The module that holds the C++ declarations the Android facade imports. */
export function androidSupportModule(product: string): string {
  return `${product}Support`
}

/**
 * The adapter files for each configured target, written from the skeleton of
 * the `@JS` facade: the integer checks for `wasm`, the Nitro spec, Swift
 * classes and entry for `nitro`, and the Swift module C++ calls for `android`.
 */
export function emitFiles(skeletonJson: unknown, config: PackConfig, nitro?: NitroNames): EmittedFile[] {
  const model = buildModel(readSkeleton(skeletonJson), config)
  const files: EmittedFile[] = []
  const wasmChecks = wasmChecksSource(model)
  if (wasmChecks !== undefined) files.push({ path: WASM_CHECKS_FILE, contents: wasmChecks })
  if (config.nitro) {
    for (const object of [...(model.functions ? [model.functions] : []), ...model.classes]) {
      files.push({ path: `specs/${object.name}.nitro.ts`, contents: nitroSpecSource(model, object, { android: config.android !== undefined }) })
      files.push({ path: `apple/${hybridClassName(object)}.swift`, contents: hybridSwiftSource(model, object) })
    }
    files.push({ path: 'react-native.js', contents: reactNativeEntrySource(model) })
  }
  if (config.nitro && config.android) {
    if (!nitro) throw new Error('the Android classes of a Nitro module are written under the names in nitro.json, and none were given')
    const { product } = config.android
    const names = {
      cxxNamespace: nitro.cxxNamespace,
      includeName: nitro.moduleName,
      swiftModule: product,
      supportHeader: androidNeedsSupport(model) ? `${androidSupportModule(product)}.h` : undefined,
    }
    for (const object of [...(model.functions ? [model.functions] : []), ...model.classes]) {
      const name = androidHybridClassName(object)
      files.push({ path: `${ANDROID_HYBRID_DIR}/${name}.hpp`, contents: androidHybridHeaderSource(model, object, names) })
      files.push({ path: `${ANDROID_HYBRID_DIR}/${name}.cpp`, contents: androidHybridSource(model, object, names) })
    }
  }
  if (config.android) {
    const { product } = config.android
    const support = androidSupportModule(product)
    files.push({
      path: `Sources/${product}/${product}.swift`,
      contents: androidFacadeSource(model, support),
      notes: androidOmissions(model).map(omission => `android: not emitted: ${omission}`),
    })
    if (androidNeedsSupport(model)) {
      files.push({ path: `Sources/${support}/include/${support}.h`, contents: androidSupportHeaderSource(model) })
      files.push({ path: `Sources/${support}/${support}.cpp`, contents: androidSupportSource(model, support) })
    }
  }
  return files
}

/** Where the BridgeJS build plugin wrote the skeleton of `facade`, under the package's build directory. */
export async function skeletonPath(packageDir: string, facade: string): Promise<string> {
  const outputs = join(packageDir, '.build/plugins/outputs')
  const packages = existsSync(outputs) ? await readdir(outputs) : []
  const found = packages
    .map(name => join(outputs, name, facade, 'destination/BridgeJS/JavaScript/BridgeJS.json'))
    .filter(path => existsSync(path))
  if (found.length !== 1) {
    throw new Error(
      `found ${found.length} BridgeJS skeletons for target \`${facade}\` under ${outputs}; ` +
        'the WebAssembly build writes it, so run `swiftstitch pack` once first',
    )
  }
  return found[0]
}

export interface EmitOptions {
  packageDir: string
  experimental: boolean
}

export async function runEmit(options: EmitOptions): Promise<string[]> {
  if (!options.experimental) {
    throw new Error('emit is experimental: its output passes `verify` on the examples of this repository only. Pass --experimental to run it')
  }
  const packageDir = resolve(options.packageDir)
  const config = await readConfig(packageDir)
  if (!config.emit) throw new Error(`swiftstitch.json in ${packageDir} has no emit block`)
  const skeleton = JSON.parse(await readFile(await skeletonPath(packageDir, config.emit.facade), 'utf8'))
  const nitro =
    config.nitro && config.android
      ? { cxxNamespace: (await readAndroidNames(packageDir)).cxxNamespace, moduleName: await readModuleName(packageDir) }
      : undefined
  const files = emitFiles(skeleton, config, nitro)
  for (const file of files) {
    const path = join(packageDir, file.path)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, file.contents)
    for (const note of file.notes ?? []) console.error(`swiftstitch emit: ${note}`)
  }
  return files.map(file => file.path)
}
