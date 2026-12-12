import { test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assemblePackage } from '../src/pack/assemble'
import { parseConfig } from '../src/pack/config'

let root: string
let packageDir: string
let wasmOutputDir: string
let stageDir: string

const config = parseConfig({
  name: 'calc',
  version: '0.1.0',
  wasm: { product: 'CalcWasm' },
  swiftpm: { product: 'CalcCore', source: true },
  android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28 },
  nitro: { target: 'CalcCore' },
})
const nitro = { moduleName: 'NitroCalc', version: '1.0.0-nightly.141.gd8c0fd3b1c0d' }

async function write(path: string, content = '') {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'swiftstitch-assemble-'))
  packageDir = join(root, 'package')
  wasmOutputDir = join(root, 'wasm-output')
  stageDir = join(root, 'stage')

  await write(join(packageDir, 'Package.swift'), '// swift-tools-version:6.3')
  await write(join(packageDir, 'Sources/CalcCore/CalcCore.swift'), 'public func add() {}')
  await write(join(packageDir, 'swiftstitch.json'), '{}')
  await write(join(packageDir, 'verify/cases.mjs'), '')
  await write(join(packageDir, '.build/debug/junk'), '')

  await write(
    join(wasmOutputDir, 'package.json'),
    JSON.stringify({
      name: 'calc',
      version: '0.0.0',
      private: true,
      exports: { '.': './index.js', './wasm': './CalcWasm.wasm' },
      dependencies: { '@bjorn3/browser_wasi_shim': '0.3.0' },
    }),
  )
  await write(join(wasmOutputDir, 'index.js'), 'export async function init() {}')
  await write(join(wasmOutputDir, 'instantiate.js'), '')
  await write(join(wasmOutputDir, 'platforms/node.js'), '')
  await write(join(wasmOutputDir, 'CalcWasm.wasm'), 'wasm-bytes')
  await write(join(wasmOutputDir, 'node_modules/leftover/index.js'), '')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('stages the Wasm output under wasm/ with a Node entry beside it', async () => {
  await assemblePackage({ config, targets: ['wasm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm' })

  expect(await readFile(join(stageDir, 'wasm/CalcWasm.wasm'), 'utf8')).toBe('wasm-bytes')
  expect(existsSync(join(stageDir, 'wasm/platforms/node.js'))).toBe(true)
  expect(existsSync(join(stageDir, 'node.js'))).toBe(true)
  expect(existsSync(join(stageDir, 'node.d.ts'))).toBe(true)
  expect(existsSync(join(stageDir, 'wasm/package.json'))).toBe(false)
  expect(existsSync(join(stageDir, 'wasm/node_modules'))).toBe(false)

  const manifest = JSON.parse(await readFile(join(stageDir, 'package.json'), 'utf8'))
  expect(manifest.version).toBe('0.1.0')
  expect(manifest.exports['.'].node.default).toBe('./node.js')
})

test('wasm alone carries no Swift sources', async () => {
  await assemblePackage({ config, targets: ['wasm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm' })
  expect(existsSync(join(stageDir, 'Package.swift'))).toBe(false)
  expect(existsSync(join(stageDir, 'swiftpm'))).toBe(false)
})

test('swiftpm adds the manifest and sources in a directory named after the package, and nothing else', async () => {
  await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
  })

  expect(existsSync(join(stageDir, 'swiftpm/calc/Package.swift'))).toBe(true)
  expect(existsSync(join(stageDir, 'swiftpm/calc/Sources/CalcCore/CalcCore.swift'))).toBe(true)
  expect((await readdir(stageDir)).sort()).toEqual(
    ['node.d.ts', 'node.js', 'package.json', 'swiftpm', 'swiftstitch-pack.json', 'wasm'].sort(),
  )
  expect((await readdir(join(stageDir, 'swiftpm/calc'))).sort()).toEqual(['Package.swift', 'Sources'])
})

test('without the source the record names the library, and no Swift file is staged', async () => {
  const closed = parseConfig({ name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' }, swiftpm: { product: 'CalcCore' } })
  const record = await assemblePackage({ config: closed, targets: ['wasm', 'swiftpm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm' })
  expect(record.targets.swiftpm).toEqual({ product: 'CalcCore' })
  expect((await readdir(stageDir, { recursive: true })).filter(path => /\.swift$|swiftpm/.test(path))).toEqual([])
})

test('nitro stages the hand-written files and the Swift package React Native reads at the root', async () => {
  await write(join(packageDir, 'nitro.json'), '{"apple":{"moduleName":"NitroCalc"}}')
  await write(join(packageDir, 'specs/Calc.nitro.ts'), 'export declare class Calc {}')
  await write(join(packageDir, 'apple/HybridCalc.swift'), 'final class HybridCalc {}')
  await write(join(packageDir, 'react-native.js'), 'export async function init() {}')

  const record = await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm', 'nitro'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    nitro,
  })

  for (const file of ['nitro.json', 'specs/Calc.nitro.ts', 'apple/HybridCalc.swift', 'react-native.js', 'NitroCalc.podspec']) {
    expect(existsSync(join(stageDir, file))).toBe(true)
  }
  const manifest = await readFile(join(stageDir, 'Package.swift'), 'utf8')
  expect(manifest).toContain('path: "swiftpm/calc/Sources/CalcCore"')
  expect(manifest).toContain('addNitrogenTargets(to: package')
  expect(await readFile(join(stageDir, 'swiftpm/calc/Package.swift'), 'utf8')).toBe('// swift-tools-version:6.3')
  expect(record.targets.nitro).toEqual({ moduleName: 'NitroCalc', target: 'CalcCore', version: nitro.version })
  expect(JSON.parse(await readFile(join(stageDir, 'package.json'), 'utf8')).swiftpmConfig.name).toBe('NitroCalc')
})

test('nitro without one of its hand-written files names the file', async () => {
  await write(join(packageDir, 'nitro.json'), '{}')
  const assemble = assemblePackage({
    config,
    targets: ['wasm', 'swiftpm', 'nitro'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    nitro,
  })
  await expect(assemble).rejects.toThrow(/specs/)
})

test('android adds each ABI directory and the compiler-written header', async () => {
  const lib = join(root, 'libCalcCxx.so')
  const runtime = join(root, 'libswiftCore.so')
  const header = join(root, 'CalcCxx-Swift.h')
  await write(lib, 'so')
  await write(runtime, 'runtime')
  await write(header, '// header')

  await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm', 'android'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    android: [{ abi: 'arm64-v8a', libraries: [lib, runtime], header }],
  })

  expect(existsSync(join(stageDir, 'android/arm64-v8a/libCalcCxx.so'))).toBe(true)
  expect(existsSync(join(stageDir, 'android/arm64-v8a/libswiftCore.so'))).toBe(true)
  expect(existsSync(join(stageDir, 'android/include/CalcCxx-Swift.h'))).toBe(true)
})

test('records what was packed, with sizes, for verify to read', async () => {
  await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
  })

  const record = JSON.parse(await readFile(join(stageDir, 'swiftstitch-pack.json'), 'utf8'))
  expect(record.name).toBe('calc')
  expect(record.toolchain).toBe('swift 6.4.3')
  expect(record.targets.wasm).toMatchObject({ product: 'CalcWasm', file: 'wasm/CalcWasm.wasm', bytes: 10 })
  expect(record.targets.swiftpm).toEqual({ product: 'CalcCore', dir: 'swiftpm/calc' })
  expect('android' in record.targets).toBe(false)
})

test('android ships the C++ headers the config names beside the compiler-written one', async () => {
  const lib = join(root, 'libCalcCxx.so')
  const header = join(root, 'CalcCxx-Swift.h')
  await write(lib, 'so')
  await write(header, '// header')
  await write(join(packageDir, 'Sources/CalcCxxSupport/include/CalcCxxSupport.h'), '#pragma once')

  await assemblePackage({
    config: parseConfig({
      name: 'calc',
      version: '0.1.0',
      wasm: { product: 'CalcWasm' },
      android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28, include: ['Sources/CalcCxxSupport/include'] },
    }),
    targets: ['wasm', 'android'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    android: [{ abi: 'arm64-v8a', libraries: [lib], header }],
  })

  expect(existsSync(join(stageDir, 'android/include/CalcCxxSupport.h'))).toBe(true)
  expect(existsSync(join(stageDir, 'android/include/CalcCxx-Swift.h'))).toBe(true)
})

test('the record says how large the module is and whether wasm-opt ran on it', async () => {
  const without = await assemblePackage({ config, targets: ['wasm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm' })
  expect(without.targets.wasm.bytes).toBe('wasm-bytes'.length)
  expect(without.targets.wasm.wasmOpt).toBeNull()

  const withIt = await assemblePackage({
    config,
    targets: ['wasm'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    wasmOpt: 'wasm-opt version 132 (version_132)',
  })
  expect(withIt.targets.wasm.wasmOpt).toBe('wasm-opt version 132 (version_132)')
  const written = JSON.parse(await readFile(join(stageDir, 'swiftstitch-pack.json'), 'utf8'))
  expect(written.targets.wasm).toEqual(withIt.targets.wasm)
})

test('the integer checks are shipped, and both entries apply them', async () => {
  await write(join(packageDir, 'wasm-checks.js'), 'written by an earlier emit')
  const integerChecks = { source: 'export function checkedExports(exports) { return exports }', unchecked: ['move: `to` is an enum'] }
  const record = await assemblePackage({ config, targets: ['wasm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm', integerChecks })

  expect(record.targets.wasm).toMatchObject({ integerChecks: true, integersUnchecked: ['move: `to` is an enum'] })
  expect(await readFile(join(stageDir, 'wasm-checks.js'), 'utf8')).toContain('checkedExports')
  expect(await readFile(join(stageDir, 'node.js'), 'utf8')).toContain("from './wasm-checks.js'")
  expect(await readFile(join(stageDir, 'browser.js'), 'utf8')).toContain("from './wasm-checks.js'")
  const manifest = JSON.parse(await readFile(join(stageDir, 'package.json'), 'utf8'))
  expect(manifest.exports['.'].browser.default).toBe('./browser.js')
})

test('without one the browser entry is the one PackageToJS wrote', async () => {
  const record = await assemblePackage({ config, targets: ['wasm'], packageDir, wasmOutputDir, stageDir, toolchain: 'swift 6.4.3', wasmSdk: 'swift-6.4.3-RELEASE_wasm' })
  expect(record.targets.wasm.integerChecks).toBe(false)
  expect('integersUnchecked' in record.targets.wasm).toBe(false)
  expect(existsSync(join(stageDir, 'browser.js'))).toBe(false)
  const manifest = JSON.parse(await readFile(join(stageDir, 'package.json'), 'utf8'))
  expect(manifest.exports['.'].browser.default).toBe('./wasm/index.js')
})

test('the record names the Swift SDK the module was built with', async () => {
  const record = await assemblePackage({
    config,
    targets: ['wasm'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm-embedded',
  })
  expect(record.targets.wasm.sdk).toBe('swift-6.4.3-RELEASE_wasm-embedded')
  const written = JSON.parse(await readFile(join(stageDir, 'swiftstitch-pack.json'), 'utf8'))
  expect(written.targets.wasm.sdk).toBe('swift-6.4.3-RELEASE_wasm-embedded')
})

test("with both the Nitro and the Android target the tarball's android/ is a Gradle module around the package's C++ classes", async () => {
  await write(join(packageDir, 'nitro.json'), '{"apple":{"moduleName":"NitroCalc"}}')
  await write(join(packageDir, 'specs/Calc.nitro.ts'), 'export declare class Calc {}')
  await write(join(packageDir, 'apple/HybridCalc.swift'), 'final class HybridCalc {}')
  await write(join(packageDir, 'react-native.js'), 'export async function init() {}')
  await write(join(packageDir, 'android/HybridCalc.hpp'), '// hpp')
  await write(join(packageDir, 'android/HybridCalc.cpp'), '// cpp')
  const lib = join(root, 'libCalcCxx.so')
  const runtime = join(root, 'libswiftCore.so')
  const header = join(root, 'CalcCxx-Swift.h')
  await write(lib, 'so')
  await write(runtime, 'runtime')
  await write(header, '// header')
  await write(join(root, 'toolchain/swiftToCxx/_SwiftCxxInteroperability.h'), '// shim')
  await write(join(root, 'toolchain/swiftToCxx/experimental-interoperability-version.json'), '6')

  const record = await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm', 'android', 'nitro'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    nitro,
    android: [{ abi: 'arm64-v8a', libraries: [lib, runtime], header }],
    nitroAndroid: { cxxLibName: 'NitroCalc', namespace: ['calc'], cxxNamespace: ['calc'], swiftToCxxDir: join(root, 'toolchain/swiftToCxx') },
  })

  for (const file of [
    'android/build.gradle',
    'android/CMakeLists.txt',
    'android/gradle.properties',
    'android/src/main/AndroidManifest.xml',
    'android/src/main/cpp/cpp-adapter.cpp',
    'android/src/main/cpp/HybridCalc.hpp',
    'android/src/main/cpp/HybridCalc.cpp',
    'android/src/main/java/com/margelo/nitro/calc/NitroCalcPackage.kt',
    'android/include/swiftToCxx/_SwiftCxxInteroperability.h',
    'android/arm64-v8a/libCalcCxx.so',
  ]) {
    expect(existsSync(join(stageDir, file))).toBe(true)
  }
  expect(existsSync(join(stageDir, 'android/include/swiftToCxx/experimental-interoperability-version.json'))).toBe(false)
  expect(await readFile(join(stageDir, 'android/CMakeLists.txt'), 'utf8')).toContain('foreach(library CalcCxx swiftCore)')
  expect(record.targets.nitro?.android).toEqual({ cxxLibName: 'NitroCalc', namespace: 'com.margelo.nitro.calc' })
})

test('without the names of an Android half the Nitro target stays as it was', async () => {
  await write(join(packageDir, 'nitro.json'), '{"apple":{"moduleName":"NitroCalc"}}')
  await write(join(packageDir, 'specs/Calc.nitro.ts'), 'export declare class Calc {}')
  await write(join(packageDir, 'apple/HybridCalc.swift'), 'final class HybridCalc {}')
  await write(join(packageDir, 'react-native.js'), 'export async function init() {}')
  const record = await assemblePackage({
    config,
    targets: ['wasm', 'swiftpm', 'nitro'],
    packageDir,
    wasmOutputDir,
    stageDir,
    toolchain: 'swift 6.4.3',
    wasmSdk: 'swift-6.4.3-RELEASE_wasm',
    nitro,
  })
  expect(record.targets.nitro?.android).toBeUndefined()
  expect(existsSync(join(stageDir, 'android'))).toBe(false)
})
