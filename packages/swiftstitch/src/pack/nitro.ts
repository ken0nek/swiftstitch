import { mkdir, readFile, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { run } from '../run'
import { nitrogenCommand } from './builders'

export interface Nitrogen {
  bin: string
  version: string
  /** The `nitro-core` this nitrogen depends on; a spec imports its decorators and types from it. */
  nitroCoreDir: string
}

/** The nitrogen this tool depends on by exact version. */
export function resolveNitrogen(): Nitrogen {
  const manifestPath = createRequire(import.meta.url).resolve('nitrogen/package.json')
  const manifest = createRequire(manifestPath)('./package.json') as { version: string; bin: string }
  return {
    bin: join(dirname(manifestPath), manifest.bin),
    version: manifest.version,
    nitroCoreDir: dirname(createRequire(manifestPath).resolve('nitro-core/package.json')),
  }
}

export async function readModuleName(packageDir: string): Promise<string> {
  const path = join(packageDir, 'nitro.json')
  let config: { apple?: { moduleName?: unknown } }
  try {
    config = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    throw new Error(`the nitro target needs a nitro.json in ${packageDir}`)
  }
  const moduleName = config.apple?.moduleName
  if (typeof moduleName !== 'string' || moduleName.length === 0) {
    throw new Error(`${path}: apple.moduleName must be a non-empty string`)
  }
  return moduleName
}

/**
 * Runs nitrogen in the staged package, which already holds the `package.json`
 * and `Package.swift` it reads. The package's own tree is left untouched.
 */
export async function runNitrogen(stageDir: string, nitrogen: Nitrogen): Promise<void> {
  const modules = join(stageDir, 'node_modules')
  await mkdir(modules)
  await symlink(nitrogen.nitroCoreDir, join(modules, 'nitro-core'))
  try {
    await run(nitrogenCommand(nitrogen.bin), { cwd: stageDir })
  } finally {
    await rm(modules, { recursive: true, force: true })
  }
}

/** The names the Android half of the module is built under, from `nitro.json`. */
export async function readAndroidNames(packageDir: string): Promise<{ cxxLibName: string; namespace: string[]; cxxNamespace: string[] }> {
  const path = join(packageDir, 'nitro.json')
  const config = JSON.parse(await readFile(path, 'utf8')) as {
    cxxNamespace?: unknown
    android?: { cxxLibName?: unknown; namespace?: unknown }
  }
  const names = (value: unknown, field: string): string[] => {
    if (!Array.isArray(value) || value.length === 0 || !value.every(name => typeof name === 'string' && name.length > 0)) {
      throw new Error(`${path}: ${field} must list at least one name`)
    }
    return value
  }
  const cxxLibName = config.android?.cxxLibName
  if (typeof cxxLibName !== 'string' || cxxLibName.length === 0) {
    throw new Error(`${path}: android.cxxLibName must be a non-empty string`)
  }
  return { cxxLibName, namespace: names(config.android?.namespace, 'android.namespace'), cxxNamespace: names(config.cxxNamespace, 'cxxNamespace') }
}
