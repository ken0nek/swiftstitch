import { test, expect } from 'bun:test'
import { macOSFloor, nodeRunnerSource, parseReport, swiftPackageUnderTest, swiftpmManifestSource } from '../src/verify/consumers'

test('the Node consumer imports the package by name, so exports is what resolves', () => {
  const source = nodeRunnerSource('@scope/calc')
  expect(source).toContain(`from '@scope/calc'`)
  expect(source).not.toContain('./wasm')
  expect(source).toContain(`from './verify/cases.mjs'`)
})

test('the Node consumer prints bigint as a decimal string', () => {
  expect(nodeRunnerSource('calc')).toContain(`typeof value === 'bigint' ? value.toString() : value`)
})

test('the SwiftPM consumer depends on the installed package by path', () => {
  const source = swiftpmManifestSource({
    toolsVersion: '6.3',
    installedPackageDir: '/tmp/consumer/node_modules/@scope/calc/swiftpm/calc',
    product: 'CalcCore',
  })
  expect(source).toStartWith('// swift-tools-version:6.3\n')
  expect(source).toContain('.package(path: "/tmp/consumer/node_modules/@scope/calc/swiftpm/calc")')
  expect(source).toContain('.product(name: "CalcCore", package: "calc")')
})

test('the SwiftPM consumer takes the macOS floor of the package it depends on', () => {
  const options = { toolsVersion: '6.0', installedPackageDir: '/tmp/consumer/node_modules/calc/swiftpm/calc', product: 'CalcCore' }
  expect(swiftpmManifestSource({ ...options, macOSFloor: '14.0' })).toContain('platforms: [.macOS("14.0")],')
  expect(swiftpmManifestSource(options)).not.toContain('platforms')
})

test('reads the macOS floor from `swift package dump-package`', () => {
  const dump = { platforms: [{ options: [], platformName: 'ios', version: '17.0' }, { options: [], platformName: 'macos', version: '14.0' }] }
  expect(macOSFloor(JSON.stringify(dump))).toBe('14.0')
  expect(macOSFloor(JSON.stringify({ platforms: [{ platformName: 'ios', version: '17.0' }] }))).toBeUndefined()
  expect(macOSFloor(JSON.stringify({ platforms: [] }))).toBeUndefined()
})

test('a consumer report is the last line of its output', () => {
  expect(parseReport('Building...\nwarning: x\n{"add":"5"}\n')).toEqual({ add: '5' })
})

test('output with no JSON object is an error that shows the output', () => {
  expect(() => parseReport('Segmentation fault\n')).toThrow(/Segmentation fault/)
})

test('the Swift consumer uses the source in the tarball, and the working copy when the tarball has none', () => {
  const dirs = { installedDir: '/tmp/c/node_modules/calc', packageDir: '/work/calc' }
  expect(swiftPackageUnderTest({ product: 'Calc', dir: 'swiftpm/calc' }, dirs)).toEqual({ dir: '/tmp/c/node_modules/calc/swiftpm/calc' })
  const local = swiftPackageUnderTest({ product: 'Calc' }, dirs)
  expect(local.dir).toBe('/work/calc')
  expect(local.notice).toMatch(/^swiftstitch verify: .*no Swift source.*\/work\/calc/)
})
