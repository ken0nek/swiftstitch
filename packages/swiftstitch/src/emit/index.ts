import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { wasmScratchPath } from '../pack/builders.ts'
import { readConfig, type PackConfig } from '../pack/config.ts'
import { readAndroidNames, readModuleName } from '../pack/nitro.ts'
import { packedAt } from '../pack/stamp.ts'
import { androidFacadeSource, androidNeedsSupport, androidOmissions, androidSupportHeaderSource, androidSupportSource } from './android.ts'
import { androidHybridClassName, androidHybridHeaderSource, androidHybridSource } from './androidHybrid.ts'
import { buildModel } from './model.ts'
import { hybridClassName, hybridSwiftSource, nitroSpecSource, reactNativeEntrySource } from './nitro.ts'
import { readSkeleton } from './skeleton.ts'

export interface EmittedFile {
  path: string
  contents: string
  notes?: string[]
}

export interface NitroNames {
  cxxNamespace: string[]
  moduleName: string
}

export const ANDROID_HYBRID_DIR = 'android'

export function androidSupportModule(product: string): string {
  return `${product}Support`
}

export function emitFiles(skeletonJson: unknown, config: PackConfig, nitro?: NitroNames): EmittedFile[] {
  const model = buildModel(readSkeleton(skeletonJson), config)
  const files: EmittedFile[] = []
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

export async function skeletonPath(packageDir: string, facade: string): Promise<string> {
  const outputs = join(wasmScratchPath(packageDir), 'plugins/outputs')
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

async function newestFacadeSource(packageDir: string, facade: string): Promise<{ path: string; mtimeMs: number } | undefined> {
  const dir = join(packageDir, 'Sources', facade)
  if (!existsSync(dir)) return undefined
  let newest: { path: string; mtimeMs: number } | undefined
  for (const entry of await readdir(dir, { recursive: true })) {
    if (!entry.endsWith('.swift')) continue
    const { mtimeMs } = await stat(join(dir, entry))
    if (!newest || mtimeMs > newest.mtimeMs) newest = { path: join(dir, entry), mtimeMs }
  }
  return newest
}

async function warnIfFacadeIsNewerThanPack(packageDir: string, facade: string, skeleton: string): Promise<void> {
  const source = await newestFacadeSource(packageDir, facade)
  if (!source) return
  const packed = Math.max((await stat(skeleton)).mtimeMs, (await packedAt(packageDir)) ?? 0)
  if (source.mtimeMs <= packed) return
  console.error(
    `swiftstitch emit: ${relative(packageDir, source.path)} changed after the last pack, so what emit reads may miss the change. Run \`swiftstitch pack\`, then emit again.`,
  )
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
  if (!config.nitro && !config.android) throw new Error(`swiftstitch.json in ${packageDir} has no nitro or android block, and emit writes the sources of those targets only`)
  const skeletonFile = await skeletonPath(packageDir, config.emit.facade)
  await warnIfFacadeIsNewerThanPack(packageDir, config.emit.facade, skeletonFile)
  const skeleton = JSON.parse(await readFile(skeletonFile, 'utf8'))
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
