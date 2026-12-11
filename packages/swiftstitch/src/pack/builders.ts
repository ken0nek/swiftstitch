import { join } from 'node:path'
import { androidTriple, type AndroidAbi } from './config'

export function swiftVersion(versionOutput: string): string {
  const match = versionOutput.match(/Swift version (\d+\.\d+(?:\.\d+)?)/)
  if (!match) throw new Error(`could not read a Swift version from \`swift --version\`:\n${versionOutput}`)
  return match[1]
}

export function swiftSdkId(version: string, platform: 'wasm' | 'android'): string {
  return `swift-${version}-RELEASE_${platform}`
}

export function installedSdks(listOutput: string): string[] {
  return listOutput.split('\n').filter(line => /^\S+_\S+$/.test(line))
}

/**
 * The SDK id named after the `swift` on `PATH`, or an error that says where
 * the id came from when no such SDK is installed.
 */
export function derivedSdkId(options: {
  /** The first line of `swift --version`. */
  toolchain: string
  platform: 'wasm' | 'android'
  installed: readonly string[]
}): string {
  const id = swiftSdkId(swiftVersion(options.toolchain), options.platform)
  if (options.installed.includes(id)) return id
  const candidates = options.installed.filter(sdk => sdk.endsWith(`_${options.platform}`))
  throw new Error(
    [
      `no Swift SDK \`${id}\` is installed. The id is derived from the \`swift\` on PATH:`,
      `  ${options.toolchain}`,
      candidates.length > 0
        ? `Installed for ${options.platform}: ${candidates.join(', ')}`
        : `For ${options.platform} none is installed (see \`swift sdk list\`).`,
      `Run with the toolchain an installed SDK is named after (\`TOOLCHAINS=<toolchain id>\`), or pass \`--${options.platform}-sdk <id>\`, which hands SwiftPM that id as it is.`,
    ].join('\n'),
  )
}

export function wasmBuildCommand(options: { product: string; sdk: string }): string[] {
  return [
    'swift',
    'package',
    '--swift-sdk',
    options.sdk,
    '--allow-writing-to-package-directory',
    'js',
    '--product',
    options.product,
    '-c',
    'release',
  ]
}

export function wasmOutputDir(packageDir: string): string {
  return join(packageDir, '.build/plugins/PackageToJS/outputs/Package')
}

export function androidScratchPath(packageDir: string, abi: AndroidAbi): string {
  return join(packageDir, '.build', `android-${abi}`)
}

export function androidBuildCommand(options: {
  product: string
  sdk: string
  abi: AndroidAbi
  minSdk: number
  packageDir: string
}): string[] {
  return [
    'swift',
    'build',
    '--swift-sdk',
    options.sdk,
    '--triple',
    androidTriple(options.abi, options.minSdk),
    '--product',
    options.product,
    '-c',
    'release',
    '--scratch-path',
    androidScratchPath(options.packageDir, options.abi),
  ]
}

export function nitrogenCommand(bin: string): string[] {
  return ['node', bin, '--log-level', 'warning']
}

/** The `DT_NEEDED` entries in `llvm-readelf -d` output. */
export function neededLibraries(readelfOutput: string): string[] {
  return [...readelfOutput.matchAll(/\(NEEDED\)\s+Shared library: \[(.+?)\]/g)].map(match => match[1])
}
