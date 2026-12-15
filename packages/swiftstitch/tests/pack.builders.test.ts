import { test, expect } from 'bun:test'
import {
  androidBuildCommand,
  androidScratchPath,
  androidStripCommand,
  derivedSdkId,
  findWasmOpt,
  installedSdks,
  neededLibraries,
  nitrogenCommand,
  swiftSdkId,
  swiftVersion,
  wasmBuildCommand,
  wasmOptNotice,
  wasmOutputDir,
} from '../src/pack/builders'

test('the Android library is stripped into a copy, so the next build does not link again', () => {
  expect(androidStripCommand({ ndkBin: '/ndk/bin', library: '/p/.build/a/libCalcCxx.so', stripped: '/p/.build/b/libCalcCxx.so' })).toEqual([
    '/ndk/bin/llvm-strip',
    '--strip-debug',
    '-o',
    '/p/.build/b/libCalcCxx.so',
    '/p/.build/a/libCalcCxx.so',
  ])
})

test('reads the toolchain version from `swift --version`', () => {
  expect(swiftVersion('Apple Swift version 6.4.3 (swift-6.4.3-RELEASE)\nTarget: arm64-apple-macosx27.0')).toBe('6.4.3')
  expect(swiftVersion('Swift version 6.4 (swift-6.4-RELEASE)')).toBe('6.4')
  expect(() => swiftVersion('zsh: command not found: swift')).toThrow(/swift --version/)
})

test('names the Swift SDK that ships with that toolchain', () => {
  expect(swiftSdkId('6.4.3', 'wasm')).toBe('swift-6.4.3-RELEASE_wasm')
  expect(swiftSdkId('6.4.3', 'android')).toBe('swift-6.4.3-RELEASE_android')
})

const sdkList = `swift-6.3.1-RELEASE_android
swift-6.3.1-RELEASE_wasm
swift-6.3.1-RELEASE_wasm-embedded
swift-6.4.3-RELEASE_wasm
`

test('reads the installed Swift SDK ids from \`swift sdk list\`', () => {
  expect(installedSdks(sdkList)).toEqual([
    'swift-6.3.1-RELEASE_android',
    'swift-6.3.1-RELEASE_wasm',
    'swift-6.3.1-RELEASE_wasm-embedded',
    'swift-6.4.3-RELEASE_wasm',
  ])
  expect(installedSdks('No Swift SDKs are currently installed.\n')).toEqual([])
})

test('derives the SDK id when that SDK is installed', () => {
  const toolchain = 'Apple Swift version 6.4.3 (swift-6.4.3-RELEASE)'
  expect(derivedSdkId({ toolchain, platform: 'wasm', installed: installedSdks(sdkList) })).toBe('swift-6.4.3-RELEASE_wasm')
})

test('a derived SDK that is not installed names the toolchain, the id, what is installed and how to choose', () => {
  const toolchain = 'swift-driver version: 1.168.6 Apple Swift version 6.4.2 (swiftlang-6.4.2.1.9 clang-2100.4.1.1)'
  let message = ''
  try {
    derivedSdkId({ toolchain, platform: 'wasm', installed: installedSdks(sdkList) })
  } catch (error) {
    message = (error as Error).message
  }
  expect(message).toContain('`swift-6.4.2-RELEASE_wasm`')
  expect(message).toContain(toolchain)
  expect(message).toContain('swift-6.3.1-RELEASE_wasm, swift-6.4.3-RELEASE_wasm')
  expect(message).not.toContain('embedded')
  expect(message).toContain('swiftstitch doctor')
  expect(message).not.toContain('_android')
  expect(message).toContain('TOOLCHAINS=')
  expect(message).toContain('--wasm-sdk')
})

test('with no SDK for the platform installed, the message says so', () => {
  expect(() => derivedSdkId({ toolchain: 'Swift version 6.4.3', platform: 'android', installed: ['swift-6.4.3-RELEASE_wasm'] })).toThrow(
    /none is installed.*--android-sdk/s,
  )
})

test('builds the Wasm product through PackageToJS in release, apart from the build the author runs in .build', () => {
  expect(wasmBuildCommand({ product: 'CalcWasm', sdk: 'swift-6.4.3-RELEASE_wasm', packageDir: '/pkg' })).toEqual([
    'swift',
    'package',
    '--scratch-path',
    '/pkg/.build/wasm',
    '--swift-sdk',
    'swift-6.4.3-RELEASE_wasm',
    '--allow-writing-to-package-directory',
    'js',
    '--product',
    'CalcWasm',
    '-c',
    'release',
  ])
  expect(wasmOutputDir('/pkg')).toBe('/pkg/.build/wasm/plugins/PackageToJS/outputs/Package')
})

test('builds the Android product per ABI, each in its own scratch path', () => {
  expect(
    androidBuildCommand({
      product: 'CalcCxx',
      sdk: 'swift-6.4.3-RELEASE_android',
      abi: 'arm64-v8a',
      minSdk: 28,
      packageDir: '/pkg',
    }),
  ).toEqual([
    'swift',
    'build',
    '--swift-sdk',
    'swift-6.4.3-RELEASE_android',
    '--triple',
    'aarch64-unknown-linux-android28',
    '--product',
    'CalcCxx',
    '-c',
    'release',
    '--scratch-path',
    '/pkg/.build/android-arm64-v8a',
  ])
  expect(androidScratchPath('/pkg', 'x86_64')).toBe('/pkg/.build/android-x86_64')
})

test('reads the shared libraries a library needs from readelf output', () => {
  const readelf = `
Dynamic section at offset 0x1e2d8 contains 31 entries:
  Tag                Type           Name/Value
  0x0000000000000001 (NEEDED)       Shared library: [libswiftCore.so]
  0x0000000000000001 (NEEDED)       Shared library: [libc++_shared.so]
  0x0000000000000001 (NEEDED)       Shared library: [libc.so]
  0x000000000000000e (SONAME)       Library soname: [libCalcCxx.so]
`
  expect(neededLibraries(readelf)).toEqual(['libswiftCore.so', 'libc++_shared.so', 'libc.so'])
})

test('runs nitrogen with node, quiet unless something is wrong', () => {
  expect(nitrogenCommand('/tool/node_modules/nitrogen/bin/nitrogen.js')).toEqual([
    'node',
    '/tool/node_modules/nitrogen/bin/nitrogen.js',
    '--log-level',
    'warning',
  ])
})

test('finds the wasm-opt PackageToJS will run, by its rule: the named file when it is executable, then PATH', () => {
  const executables = new Set(['/opt/binaryen/bin/wasm-opt', '/usr/local/bin/wasm-opt'])
  const isExecutable = (path: string) => executables.has(path)

  expect(findWasmOpt({ JAVASCRIPTKIT_WASM_OPT_EXEC: '/opt/binaryen/bin/wasm-opt', PATH: '/usr/local/bin' }, isExecutable)).toBe(
    '/opt/binaryen/bin/wasm-opt',
  )
  expect(findWasmOpt({ JAVASCRIPTKIT_WASM_OPT_EXEC: '/nowhere/wasm-opt', PATH: '/usr/bin:/usr/local/bin' }, isExecutable)).toBe(
    '/usr/local/bin/wasm-opt',
  )
  expect(findWasmOpt({ PATH: '/usr/bin:/bin' }, isExecutable)).toBeUndefined()
  expect(findWasmOpt({}, isExecutable)).toBeUndefined()
})

test('the notice for a module that was not optimized says what it still holds and how to change that', () => {
  const notice = wasmOptNotice()
  expect(notice).toStartWith('swiftstitch pack: ')
  expect(notice).toContain('wasm-opt')
  expect(notice).toContain('JAVASCRIPTKIT_WASM_OPT_EXEC')
  expect(notice.split('\n')).toHaveLength(1)
})
