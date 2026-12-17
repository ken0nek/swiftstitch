import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { DOCTOR_HINT } from '../run.ts'
import { androidTriple, type AndroidAbi } from './config.ts'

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

export function derivedSdkId(options: {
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
      DOCTOR_HINT,
    ].join('\n'),
  )
}

// Not the package's own `.build`: a native release build there and this one each delete the swift-syntax the other compiled.
export function wasmScratchPath(packageDir: string): string {
  return join(packageDir, '.build/wasm')
}

export function wasmBuildCommand(options: { product: string; sdk: string; packageDir: string }): string[] {
  return [
    'swift',
    'package',
    '--scratch-path',
    wasmScratchPath(options.packageDir),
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

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// Not a plain PATH lookup: this repeats the rule of PackageToJS, so the record names the `wasm-opt` that ran.
export function findWasmOpt(
  env: Record<string, string | undefined>,
  isExecutable: (path: string) => boolean = isExecutableFile,
): string | undefined {
  const named = env.JAVASCRIPTKIT_WASM_OPT_EXEC
  if (named && isExecutable(named)) return named
  return (env.PATH ?? '')
    .split(delimiter)
    .filter(dir => dir.length > 0)
    .map(dir => join(dir, 'wasm-opt'))
    .find(isExecutable)
}

export function wasmOptNotice(): string {
  return (
    'swiftstitch pack: wasm-opt was not found, so the module ships as linked, not optimized, with its name section. ' +
    'Install binaryen or set JAVASCRIPTKIT_WASM_OPT_EXEC=<path to wasm-opt>, and pack again.'
  )
}

export function wasmOutputDir(packageDir: string): string {
  return join(wasmScratchPath(packageDir), 'plugins/PackageToJS/outputs/Package')
}

export function dependenciesCommand(packageDir: string): string[] {
  return ['swift', 'package', '--scratch-path', wasmScratchPath(packageDir), 'show-dependencies', '--format', 'json']
}

// Not without a scratch path: SwiftPM then writes a `.build` beside the `Package.swift` it reads, which is a dependency's directory.
export function manifestCommand(scratchPath: string): string[] {
  return ['swift', 'package', '--scratch-path', scratchPath, 'dump-package']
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

export function androidStripCommand(options: { ndkBin: string; library: string; stripped: string }): string[] {
  return [join(options.ndkBin, 'llvm-strip'), '--strip-debug', '-o', options.stripped, options.library]
}

export function nitrogenCommand(bin: string): string[] {
  return ['node', bin, '--log-level', 'warning']
}

export function neededLibraries(readelfOutput: string): string[] {
  return [...readelfOutput.matchAll(/\(NEEDED\)\s+Shared library: \[(.+?)\]/g)].map(match => match[1])
}
