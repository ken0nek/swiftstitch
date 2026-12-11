import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CONFIG_FILE = 'swiftstitch.json'

const ANDROID_ARCH = {
  'arm64-v8a': 'aarch64',
  'x86_64': 'x86_64',
} as const

export type AndroidAbi = keyof typeof ANDROID_ARCH
export type Target = 'wasm' | 'swiftpm' | 'android' | 'nitro'

export interface PackConfig {
  name: string
  version: string
  wasm: { product: string }
  swiftpm?: { product: string }
  /** `include` lists directories of C++ headers the compiler-written header depends on. */
  android?: { product: string; abis: AndroidAbi[]; minSdk: number; include?: string[] }
  /** `target` is the SwiftPM target the Hybrid classes import, with its sources at `Sources/<target>`. */
  nitro?: { target: string }
  /**
   * What `emit` reads and writes for: `facade` is the `@JS` target, `core` the module its
   * functions forward to, and `typePrefix` what a facade type's name adds to the core's.
   */
  emit?: { facade: string; core: string; typePrefix: string }
}

export interface TargetSelection {
  targets: Target[]
  skipped: { target: Target; reason: string }[]
}

/** Targets whose consumer a plain `verify` cannot run: each needs a device or a simulator. */
const EXPERIMENTAL_TARGETS: ReadonlySet<Target> = new Set(['android', 'nitro'])

export function androidArch(abi: AndroidAbi): string {
  return ANDROID_ARCH[abi]
}

export function androidTriple(abi: AndroidAbi, minSdk: number): string {
  return `${ANDROID_ARCH[abi]}-unknown-linux-android${minSdk}`
}

export function parseConfig(input: unknown): PackConfig {
  const raw = record(input, CONFIG_FILE)
  const config: PackConfig = {
    name: nonEmptyString(raw.name, 'name'),
    version: nonEmptyString(raw.version, 'version'),
    wasm: { product: nonEmptyString(record(raw.wasm ?? {}, 'wasm').product, 'wasm.product') },
  }
  if (config.version === '0.0.0') {
    throw new Error(`${CONFIG_FILE}: version 0.0.0 is the placeholder PackageToJS writes; set a real version`)
  }
  if (raw.swiftpm !== undefined) {
    config.swiftpm = { product: nonEmptyString(record(raw.swiftpm, 'swiftpm').product, 'swiftpm.product') }
  }
  if (raw.android !== undefined) {
    const android = record(raw.android, 'android')
    const abis = android.abis
    if (!Array.isArray(abis) || abis.length === 0) {
      throw new Error(`${CONFIG_FILE}: android.abis must list at least one ABI`)
    }
    for (const abi of abis) {
      if (!(abi in ANDROID_ARCH)) {
        throw new Error(
          `${CONFIG_FILE}: android.abis: unsupported ABI \`${abi}\` (supported: ${Object.keys(ANDROID_ARCH).join(', ')})`,
        )
      }
    }
    if (typeof android.minSdk !== 'number' || !Number.isInteger(android.minSdk)) {
      throw new Error(`${CONFIG_FILE}: android.minSdk must be an integer API level`)
    }
    config.android = {
      product: nonEmptyString(android.product, 'android.product'),
      abis: abis as AndroidAbi[],
      minSdk: android.minSdk,
    }
    if (android.include !== undefined) {
      const include = android.include
      if (!Array.isArray(include) || !include.every(dir => typeof dir === 'string' && dir.length > 0)) {
        throw new Error(`${CONFIG_FILE}: android.include must list header directories`)
      }
      config.android.include = include
    }
  }
  if (raw.nitro !== undefined) {
    if (!config.swiftpm) {
      throw new Error(`${CONFIG_FILE}: nitro needs a swiftpm block: that target ships the Swift sources nitro builds`)
    }
    config.nitro = { target: nonEmptyString(record(raw.nitro, 'nitro').target, 'nitro.target') }
  }
  if (raw.emit !== undefined) {
    const emit = record(raw.emit, 'emit')
    if (emit.typePrefix !== undefined && typeof emit.typePrefix !== 'string') {
      throw new Error(`${CONFIG_FILE}: emit.typePrefix must be a string`)
    }
    config.emit = {
      facade: nonEmptyString(emit.facade, 'emit.facade'),
      core: nonEmptyString(emit.core, 'emit.core'),
      typePrefix: emit.typePrefix ?? '',
    }
  }
  return config
}

export async function readConfig(packageDir: string): Promise<PackConfig> {
  const path = join(packageDir, CONFIG_FILE)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new Error(`no ${CONFIG_FILE} in ${packageDir}`)
  }
  return parseConfig(JSON.parse(text))
}

export function selectTargets(config: PackConfig, options: { experimental: boolean }): TargetSelection {
  const configured: Target[] = ['wasm']
  if (config.swiftpm) configured.push('swiftpm')
  if (config.android) configured.push('android')
  if (config.nitro) configured.push('nitro')

  const selection: TargetSelection = { targets: [], skipped: [] }
  for (const target of configured) {
    if (EXPERIMENTAL_TARGETS.has(target) && !options.experimental) {
      selection.skipped.push({ target, reason: 'experimental: pass --experimental to include it' })
    } else {
      selection.targets.push(target)
    }
  }
  return selection
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${CONFIG_FILE}: ${field} must be an object`)
  }
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${CONFIG_FILE}: ${field} must be a non-empty string`)
  }
  return value
}
