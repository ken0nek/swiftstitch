import { test, expect } from 'bun:test'
import { composePackageJson, nitroPackageManifestSource, nodeEntrySource, podspecSource } from '../src/pack/manifest'
import { parseConfig } from '../src/pack/config'

const config = parseConfig({
  name: 'calc',
  version: '0.1.0',
  wasm: { product: 'CalcWasm' },
  swiftpm: { product: 'CalcCore' },
  android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28 },
  nitro: { target: 'CalcCore' },
})
const nitro = { moduleName: 'NitroCalc', version: '1.0.0-nightly.141.gd8c0fd3b1c0d' }

const packageToJs = {
  name: 'calc',
  version: '0.0.0',
  type: 'module',
  private: true,
  exports: { '.': './index.js', './wasm': './CalcWasm.wasm' },
  dependencies: { '@bjorn3/browser_wasi_shim': '0.3.0' },
}

test('the package is publishable: real name and version, never private', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm', 'swiftpm'])
  expect(manifest.name).toBe('calc')
  expect(manifest.version).toBe('0.1.0')
  expect(manifest.type).toBe('module')
  expect('private' in manifest).toBe(false)
})

test('node resolves to the Node entry, everything else to the browser entry', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm'])
  expect(manifest.exports['.']).toEqual({
    node: { types: './node.d.ts', default: './node.js' },
    browser: { types: './wasm/index.d.ts', default: './wasm/index.js' },
    default: { types: './wasm/index.d.ts', default: './wasm/index.js' },
  })
  expect(manifest.exports['./wasm']).toBe('./wasm/CalcWasm.wasm')
})

test('carries the dependencies the Wasm glue imports', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm'])
  expect(manifest.dependencies).toEqual({ '@bjorn3/browser_wasi_shim': '0.3.0' })
})

test('ships only the files of the targets that were built', () => {
  expect(composePackageJson(config, packageToJs, ['wasm']).files).toEqual([
    'node.js',
    'node.d.ts',
    'wasm/',
    'swiftstitch-pack.json',
  ])
  expect(composePackageJson(config, packageToJs, ['wasm', 'swiftpm', 'android']).files).toEqual([
    'node.js',
    'node.d.ts',
    'wasm/',
    'swiftstitch-pack.json',
    'swiftpm/',
    'android/',
  ])
})

test('nitro adds a react-native entry that wins over the Wasm ones', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm', 'swiftpm', 'nitro'], nitro)
  expect(Object.keys(manifest.exports['.'])).toEqual(['react-native', 'node', 'browser', 'default'])
  expect(manifest.exports['.']['react-native']).toEqual({ default: './react-native.js' })
  expect(manifest.imports).toEqual({ '#nitro/*': './nitrogen/generated/shared/javascript/*.cjs' })
  expect(manifest.files).toEqual(expect.arrayContaining(['react-native.js', 'Package.swift', 'NitroCalc.podspec', 'nitrogen/generated/', 'apple/', 'specs/']))
})

test('nitro names the Swift package React Native links, and the Nitro module it depends on', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm', 'swiftpm', 'nitro'], nitro)
  expect(manifest.swiftpmConfig).toEqual({ name: 'NitroCalc', dependencies: ['react-native-nitro-modules'] })
})

test('nitro pins its peers to the nitrogen that generated the bindings, and keeps them optional', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm', 'swiftpm', 'nitro'], nitro)
  expect(manifest.peerDependencies).toEqual({
    'nitro-core': '1.0.0-nightly.141.gd8c0fd3b1c0d',
    'react-native-nitro-modules': '1.0.0-nightly.141.gd8c0fd3b1c0d',
  })
  expect(manifest.peerDependenciesMeta).toEqual({
    'nitro-core': { optional: true },
    'react-native-nitro-modules': { optional: true },
  })
})

test('without nitro the package names no React Native field', () => {
  const manifest = composePackageJson(config, packageToJs, ['wasm', 'swiftpm'])
  expect('react-native' in manifest.exports['.']).toBe(false)
  for (const field of ['imports', 'swiftpmConfig', 'peerDependencies', 'peerDependenciesMeta']) {
    expect(field in manifest).toBe(false)
  }
})

test('the Swift package React Native builds holds the core target and the nitrogen targets', () => {
  const source = nitroPackageManifestSource({ moduleName: 'NitroCalc', target: 'CalcCore', swiftPackageDir: 'swiftpm/calc' })
  expect(source).toStartWith('// swift-tools-version: 6.4\n')
  expect(source).toContain('name: "NitroCalc"')
  expect(source).toContain('.target(name: "CalcCore", path: "swiftpm/calc/Sources/CalcCore")')
  expect(source).toContain('addNitrogenTargets(to: package, dependencies: ["CalcCore"])')
  expect(source).not.toContain('JavaScriptKit')
})

test('the podspec carries metadata only, for the React Native CLI to find the package', () => {
  const source = podspecSource('NitroCalc')
  expect(source).toContain('s.name = "NitroCalc"')
  expect(source).not.toContain('source_files')
})

test('the Node entry instantiates with the Node setup PackageToJS leaves unexported', () => {
  const source = nodeEntrySource()
  expect(source).toContain(`from './wasm/instantiate.js'`)
  expect(source).toContain(`from './wasm/platforms/node.js'`)
  expect(source).toContain('export async function init')
})
