import type { PackConfig, Target } from './config'

export const PACK_RECORD_FILE = 'swiftstitch-pack.json'
export const WASM_DIR = 'wasm'

interface EntryPoint {
  types: string
  default: string
}

export interface PackedPackageJson {
  name: string
  version: string
  type: 'module'
  exports: {
    '.': { 'react-native'?: { default: string }; node: EntryPoint; browser: EntryPoint; default: EntryPoint }
    './wasm': string
  }
  imports?: Record<string, string>
  files: string[]
  dependencies: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional: true }>
  swiftpmConfig?: { name: string; dependencies: string[] }
}

/** What the packed `package.json` needs to know about the Nitro module. */
export interface NitroPackage {
  /** `apple.moduleName` in `nitro.json`: the Swift package, its library product and the podspec. */
  moduleName: string
  /** The version of the nitrogen that generated the bindings. */
  version: string
}

export const NITRO_ENTRY_FILE = 'react-native.js'
export const NITRO_SOURCE_PATHS = ['nitro.json', 'specs', 'apple', NITRO_ENTRY_FILE] as const
const NITRO_PEERS = ['nitro-core', 'react-native-nitro-modules'] as const

/** Where the author's Swift package sits in the tarball; SwiftPM names a path dependency after this directory. */
export function swiftPackageDir(config: PackConfig): string {
  return `swiftpm/${config.name.split('/').at(-1)}`
}

/** The fields of the `package.json` PackageToJS writes that the packed one is built from. */
export interface PackageToJsManifest {
  exports?: Record<string, unknown>
  dependencies?: Record<string, string>
}

export function composePackageJson(
  config: PackConfig,
  packageToJs: PackageToJsManifest,
  targets: readonly Target[],
  nitro?: NitroPackage,
): PackedPackageJson {
  const browser: EntryPoint = { types: `./${WASM_DIR}/index.d.ts`, default: `./${WASM_DIR}/index.js` }
  const files = ['node.js', 'node.d.ts', `${WASM_DIR}/`, PACK_RECORD_FILE]
  if (targets.includes('swiftpm')) files.push('swiftpm/')
  if (targets.includes('android')) files.push('android/')

  const manifest: PackedPackageJson = {
    name: config.name,
    version: config.version,
    type: 'module',
    exports: {
      '.': {
        node: { types: './node.d.ts', default: './node.js' },
        browser,
        default: browser,
      },
      './wasm': `./${WASM_DIR}/${wasmFileName(config, packageToJs)}`,
    },
    files,
    dependencies: { ...packageToJs.dependencies },
  }
  if (!targets.includes('nitro')) return manifest
  if (!nitro) throw new Error('nitro was selected but no Nitro module was described')

  // Conditions match in key order, and Metro asserts `default` too, so `react-native` goes first.
  manifest.exports['.'] = { 'react-native': { default: `./${NITRO_ENTRY_FILE}` }, ...manifest.exports['.'] }
  manifest.imports = { '#nitro/*': './nitrogen/generated/shared/javascript/*.cjs' }
  files.push(NITRO_ENTRY_FILE, 'Package.swift', `${nitro.moduleName}.podspec`, 'nitrogen/generated/', 'apple/', 'specs/')
  // Optional, or `npm install` in a Node consumer installs React Native to satisfy them.
  manifest.peerDependencies = Object.fromEntries(NITRO_PEERS.map(name => [name, nitro.version]))
  manifest.peerDependenciesMeta = Object.fromEntries(NITRO_PEERS.map(name => [name, { optional: true as const }]))
  manifest.swiftpmConfig = { name: nitro.moduleName, dependencies: ['react-native-nitro-modules'] }
  return manifest
}

/**
 * The Swift package React Native links. It builds the core target from the
 * author's sources and leaves the rest of the author's manifest out, so an
 * app resolves no dependency of the other targets. nitrogen appends
 * `addNitrogenTargets` to it.
 */
export function nitroPackageManifestSource(options: { moduleName: string; target: string; swiftPackageDir: string }): string {
  return `// swift-tools-version: 6.4
import PackageDescription

let package = Package(
    name: "${options.moduleName}",
    platforms: [.iOS(.v16)],
    targets: [
        .target(name: "${options.target}", path: "${options.swiftPackageDir}/Sources/${options.target}")
    ]
)

addNitrogenTargets(to: package, dependencies: ["${options.target}"])
`
}

export function podspecSource(moduleName: string): string {
  return `require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name = "${moduleName}"
  s.version = package["version"]
  s.summary = package["name"]
  s.homepage = "https://www.npmjs.com/package/#{package["name"]}"
  s.license = "UNLICENSED"
  s.authors = package["name"]
  s.source = { :path => "." }
  s.ios.deployment_target = "16.0"
end
`
}

export function wasmFileName(config: PackConfig, packageToJs: PackageToJsManifest): string {
  const exported = packageToJs.exports?.['./wasm']
  return typeof exported === 'string' ? exported.replace(/^\.\//, '') : `${config.wasm.product}.wasm`
}

// Not PackageToJS's `--default-platform node`: it writes this same body into the one `index.js`,
// and the `browser` and `default` conditions point at that file.
export function nodeEntrySource(): string {
  return `import { instantiate } from './${WASM_DIR}/instantiate.js'
import { defaultNodeSetup } from './${WASM_DIR}/platforms/node.js'

export async function init(options) {
  return instantiate(await defaultNodeSetup(options))
}
`
}

export function nodeEntryTypes(): string {
  return `import type { instantiate } from './${WASM_DIR}/instantiate.js'
import type { DefaultNodeSetupOptions } from './${WASM_DIR}/platforms/node.js'

export declare function init(options?: DefaultNodeSetupOptions): ReturnType<typeof instantiate>
`
}
