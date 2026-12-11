import type { PackConfig, Target } from './config'

export const PACK_RECORD_FILE = 'swiftstitch-pack.json'
export const WASM_DIR = 'wasm'
/** The module `emit` writes when the facade takes an integer WebAssembly would wrap; `pack` ships it when the package has one. */
export const WASM_CHECKS_FILE = 'wasm-checks.js'
export const BROWSER_ENTRY_FILE = 'browser.js'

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
  options: { integerChecks?: boolean } = {},
): PackedPackageJson {
  const browser: EntryPoint = {
    types: `./${WASM_DIR}/index.d.ts`,
    default: options.integerChecks ? `./${BROWSER_ENTRY_FILE}` : `./${WASM_DIR}/index.js`,
  }
  const files = ['node.js', 'node.d.ts', `${WASM_DIR}/`, PACK_RECORD_FILE]
  if (options.integerChecks) files.push(BROWSER_ENTRY_FILE, WASM_CHECKS_FILE)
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

/** The browser entry when the package has integer checks: PackageToJS's own entry, with its exports checked. */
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

/** What the Android half of the Nitro module is built from: names from `nitro.json`, and what `pack` built for Android. */
export interface NitroAndroidModule {
  /** `android.cxxLibName` in `nitro.json`: the CMake library, and what `System.loadLibrary` takes. */
  cxxLibName: string
  /** `android.namespace` in `nitro.json`, under `com.margelo.nitro`. */
  namespace: string[]
  /** `cxxNamespace` in `nitro.json`, under `margelo::nitro`. */
  cxxNamespace: string[]
  /** The C++ sources of the package's Hybrid classes, as file names. */
  sources: string[]
  abis: string[]
  /** Per ABI the same set: the Swift library first, then the Swift runtime libraries, as file names. */
  libraries: string[]
  minSdk: number
}

/** Where the package keeps the C++ Hybrid classes Nitro calls on Android, and where they sit in the tarball's Gradle module. */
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

# The Swift library and the Swift runtime libraries it needs, as they were built for each ABI.
foreach(library ${libraries.join(' ')})
  add_library(\${library} SHARED IMPORTED)
  set_target_properties(\${library} PROPERTIES IMPORTED_LOCATION "\${CMAKE_CURRENT_SOURCE_DIR}/\${ANDROID_ABI}/lib\${library}.so")
endforeach()

find_library(LOG_LIB log)
# c++_shared is named, and before the Swift libraries: libswiftCore.so exports its own type information for
# std::exception, and the library named first is the one a symbol binds to. With Swift's copy first, a
# catch (const std::exception&) here no longer matches a std::runtime_error.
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
    classpath "com.android.tools.build:gradle:9.3.1"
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
  return [`${module.cxxLibName}_compileSdkVersion=36`, `${module.cxxLibName}_targetSdkVersion=36`, `${module.cxxLibName}_ndkVersion=30.0.16248370`, ''].join('\n')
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
