import { CONFIG_FILE, type PackConfig, type Target } from './config.ts'
import { THIRD_PARTY_FILE, type Licenses } from './licenses.ts'

export const PACK_RECORD_FILE = 'swiftstitch-pack.json'
export const WASM_DIR = 'wasm'
export const WASM_CHECKS_FILE = 'wasm-checks.js'
export const BROWSER_ENTRY_FILE = 'browser.js'

interface EntryPoint {
  types: string
  default: string
}

export interface PackedPackageJson {
  name: string
  version: string
  private?: true
  license?: string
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

export interface NitroPackage {
  moduleName: string
  version: string
}

export const NITRO_ENTRY_FILE = 'react-native.js'
export const NITRO_SOURCE_PATHS = ['nitro.json', 'specs', 'apple', NITRO_ENTRY_FILE] as const
const NITRO_PEERS = ['nitro-core', 'react-native-nitro-modules'] as const

export function swiftPackageDir(config: PackConfig): string {
  return `swiftpm/${config.name.split('/').at(-1)}`
}

export function sourceNotice(config: PackConfig): string {
  return config.swiftpm?.source
    ? `swiftstitch pack: the package holds your Swift source, Package.swift and all of Sources/, and everyone who installs it can read it. To leave it out, set \`swiftpm.source\` to false in ${CONFIG_FILE}.`
    : `swiftstitch pack: your Swift source is not in the package. To ship it, set \`swiftpm.source\` to true in ${CONFIG_FILE}.`
}

export interface PackageToJsManifest {
  exports?: Record<string, unknown>
  dependencies?: Record<string, string>
}

export function composePackageJson(
  config: PackConfig,
  packageToJs: PackageToJsManifest,
  targets: readonly Target[],
  nitro?: NitroPackage,
  options: { integerChecks?: boolean; readmes?: readonly string[]; licenses?: Licenses } = {},
): PackedPackageJson {
  const browser: EntryPoint = {
    types: `./${WASM_DIR}/index.d.ts`,
    default: options.integerChecks ? `./${BROWSER_ENTRY_FILE}` : `./${WASM_DIR}/index.js`,
  }
  const files = ['node.js', 'node.d.ts', `${WASM_DIR}/`, PACK_RECORD_FILE]
  if (options.integerChecks) files.push(BROWSER_ENTRY_FILE, WASM_CHECKS_FILE)
  files.push(...(options.readmes ?? []))
  if (options.licenses) files.push(...options.licenses.author, THIRD_PARTY_FILE)
  if (targets.includes('swiftpm') && config.swiftpm?.source) files.push('swiftpm/')
  if (targets.includes('android')) files.push('android/')

  const manifest: PackedPackageJson = {
    name: config.name,
    version: config.version,
    ...(config.private && { private: true as const }),
    ...(options.licenses?.field && { license: options.licenses.field }),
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

  // First, not last: conditions match in key order, and Metro asserts `default` too.
  manifest.exports['.'] = { 'react-native': { default: `./${NITRO_ENTRY_FILE}` }, ...manifest.exports['.'] }
  manifest.imports = { '#nitro/*': './nitrogen/generated/shared/javascript/*.cjs' }
  files.push(NITRO_ENTRY_FILE, 'Package.swift', `${nitro.moduleName}.podspec`, 'nitrogen/generated/', 'apple/', 'specs/')
  // Not plain peers: `npm install` in a Node consumer would install React Native to satisfy them.
  manifest.peerDependencies = Object.fromEntries(NITRO_PEERS.map(name => [name, nitro.version]))
  manifest.peerDependenciesMeta = Object.fromEntries(NITRO_PEERS.map(name => [name, { optional: true as const }]))
  manifest.swiftpmConfig = { name: nitro.moduleName, dependencies: ['react-native-nitro-modules'] }
  return manifest
}

// Not the author's manifest: an app would resolve the dependencies of every other target, JavaScriptKit among them.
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
  s.license = package["license"] || "UNLICENSED"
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

// Not PackageToJS's `--default-platform node`: it writes the one `index.js` that `browser` and `default` point at.
export function nodeEntrySource(options: { integerChecks?: boolean } = {}): string {
  if (!options.integerChecks) {
    return `import { instantiate } from './${WASM_DIR}/instantiate.js'
import { defaultNodeSetup } from './${WASM_DIR}/platforms/node.js'

export async function init(options) {
  return instantiate(await defaultNodeSetup(options))
}
`
  }
  return `import { instantiate } from './${WASM_DIR}/instantiate.js'
import { defaultNodeSetup } from './${WASM_DIR}/platforms/node.js'
import { checkedExports } from './${WASM_CHECKS_FILE}'

export async function init(options) {
  const instance = await instantiate(await defaultNodeSetup(options))
  return { ...instance, exports: checkedExports(instance.exports) }
}
`
}

export function browserEntrySource(): string {
  return `import { init as initWasm } from './${WASM_DIR}/index.js'
import { checkedExports } from './${WASM_CHECKS_FILE}'

export async function init(options) {
  const instance = await initWasm(options)
  return { ...instance, exports: checkedExports(instance.exports) }
}
`
}

export function nodeEntryTypes(): string {
  return `import type { instantiate } from './${WASM_DIR}/instantiate.js'
import type { DefaultNodeSetupOptions } from './${WASM_DIR}/platforms/node.js'

export declare function init(options?: DefaultNodeSetupOptions): ReturnType<typeof instantiate>
`
}

export interface NitroAndroidModule {
  cxxLibName: string
  namespace: string[]
  cxxNamespace: string[]
  sources: string[]
  abis: string[]
  libraries: string[]
  minSdk: number
}

export const NITRO_ANDROID_SOURCE_DIR = 'android'
export const NITRO_ANDROID_STAGED_SOURCE_DIR = 'android/src/main/cpp'

function libraryName(file: string): string {
  return file.replace(/^lib/, '').replace(/\.so$/, '')
}

export function nitroAndroidCMakeSource(module: NitroAndroidModule): string {
  const libraries = module.libraries.map(libraryName)
  return `cmake_minimum_required(VERSION 3.22.1)
project(${module.cxxLibName} LANGUAGES C CXX)

add_library(${module.cxxLibName} SHARED
  src/main/cpp/cpp-adapter.cpp
${module.sources.filter(file => file.endsWith('.cpp')).map(file => `  src/main/cpp/${file}`).join('\n')}
)
target_compile_features(${module.cxxLibName} PUBLIC cxx_std_20)

include(\${CMAKE_CURRENT_SOURCE_DIR}/../nitrogen/generated/android/${module.cxxLibName}+autolinking.cmake)

target_include_directories(${module.cxxLibName} PRIVATE src/main/cpp include)

foreach(library ${libraries.join(' ')})
  add_library(\${library} SHARED IMPORTED)
  set_target_properties(\${library} PROPERTIES IMPORTED_LOCATION "\${CMAKE_CURRENT_SOURCE_DIR}/\${ANDROID_ABI}/lib\${library}.so")
endforeach()

find_library(LOG_LIB log)
# c++_shared stays before the Swift libraries: libswiftCore.so exports its own type information for std::exception,
# and with that copy first a catch (const std::exception&) here no longer matches a std::runtime_error.
target_link_libraries(${module.cxxLibName} \${LOG_LIB} android c++_shared ${libraries.join(' ')})
`
}

export function nitroAndroidGradleSource(module: NitroAndroidModule): string {
  const property = (name: string) => `rootProject.ext.has("${name}") ? rootProject.ext.get("${name}") : project.properties["${module.cxxLibName}_${name}"]`
  return `buildscript {
  repositories {
    google()
    mavenCentral()
  }

  dependencies {
    classpath "com.android.tools.build:gradle:9.5.3"
  }
}

apply plugin: "com.android.library"
apply plugin: "org.jetbrains.kotlin.android"
apply from: "../nitrogen/generated/android/${module.cxxLibName}+autolinking.gradle"
apply plugin: "com.facebook.react"

android {
  namespace "com.margelo.nitro.${module.namespace.join('.')}"

  ndkVersion ${property('ndkVersion')}
  compileSdkVersion ((${property('compileSdkVersion')}) as Integer)

  defaultConfig {
    minSdkVersion ${module.minSdk}
    targetSdkVersion ((${property('targetSdkVersion')}) as Integer)

    externalNativeBuild {
      cmake {
        cppFlags "-frtti -fexceptions -Wall -fstack-protector-all"
        arguments "-DANDROID_STL=c++_shared", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON"
        abiFilters ${module.abis.map(abi => `"${abi}"`).join(', ')}
      }
    }
  }

  externalNativeBuild {
    cmake {
      path "CMakeLists.txt"
    }
  }

  packagingOptions {
    excludes = [
      "META-INF",
      "META-INF/**",
      "**/libc++_shared.so",
      "**/libNitroModules.so",
      "**/libfbjni.so",
      "**/libjsi.so",
      "**/libreactnative.so",
      "**/libhermes.so"
    ]
  }

  buildFeatures {
    prefab true
  }

  compileOptions {
    sourceCompatibility JavaVersion.VERSION_1_8
    targetCompatibility JavaVersion.VERSION_1_8
  }
}

repositories {
  mavenCentral()
  google()
}

dependencies {
  implementation "com.facebook.react:react-android"
  implementation project(":react-native-nitro-modules")
}
`
}

export function nitroAndroidGradlePropertiesSource(module: NitroAndroidModule): string {
  return [`${module.cxxLibName}_compileSdkVersion=37`, `${module.cxxLibName}_targetSdkVersion=37`, `${module.cxxLibName}_ndkVersion=30.0.16248370`, ''].join('\n')
}

export function nitroAndroidAdapterSource(module: NitroAndroidModule, appleModuleName: string): string {
  return `#include <${appleModuleName}/private/${module.cxxLibName}OnLoad.hpp>
#include <fbjni/fbjni.h>
#include <jni.h>

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, []() { margelo::nitro::${module.cxxNamespace.join('::')}::registerAllNatives(); });
}
`
}

export function nitroAndroidPackagePath(module: NitroAndroidModule): string {
  return `android/src/main/java/com/margelo/nitro/${module.namespace.join('/')}/${module.cxxLibName}Package.kt`
}

export function nitroAndroidPackageSource(module: NitroAndroidModule): string {
  return `package com.margelo.nitro.${module.namespace.join('.')}

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider

class ${module.cxxLibName}Package : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? = null

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider { HashMap() }

    companion object {
        init {
            ${module.cxxLibName}OnLoad.initializeNative()
        }
    }
}
`
}

export const NITRO_ANDROID_MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
</manifest>
`
