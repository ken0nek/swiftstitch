import { test, expect } from 'bun:test'
import { parseConfig, selectTargets } from '../src/pack/config'

const base = { name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' } }

test('accepts the smallest config', () => {
  expect(parseConfig(base)).toEqual(base)
})

test('rejects the placeholder version PackageToJS writes', () => {
  expect(() => parseConfig({ ...base, version: '0.0.0' })).toThrow(/version/)
})

test('rejects a missing name, version or wasm product', () => {
  expect(() => parseConfig({ ...base, name: '' })).toThrow(/name/)
  expect(() => parseConfig({ name: 'calc', wasm: base.wasm })).toThrow(/version/)
  expect(() => parseConfig({ name: 'calc', version: '0.1.0' })).toThrow(/wasm\.product/)
})

test('rejects an Android ABI it cannot build', () => {
  const android = { product: 'CalcCxx', abis: ['mips'], minSdk: 28 }
  expect(() => parseConfig({ ...base, android })).toThrow(/mips/)
})

test('android is skipped, with the flag named, unless experimental', () => {
  const config = parseConfig({
    ...base,
    swiftpm: { product: 'CalcCore' },
    android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28 },
  })
  const stable = selectTargets(config, { experimental: false })
  expect(stable.targets).toEqual(['wasm', 'swiftpm'])
  expect(stable.skipped).toEqual([{ target: 'android', reason: expect.stringContaining('--experimental') }])

  const experimental = selectTargets(config, { experimental: true })
  expect(experimental.targets).toEqual(['wasm', 'swiftpm', 'android'])
  expect(experimental.skipped).toEqual([])
})

test('the nitro target names the core target its Hybrid classes import', () => {
  const config = parseConfig({ ...base, swiftpm: { product: 'CalcCore', source: true }, nitro: { target: 'CalcCore' } })
  expect(config.nitro).toEqual({ target: 'CalcCore' })
  expect(() => parseConfig({ ...base, swiftpm: { product: 'CalcCore', source: true }, nitro: {} })).toThrow(/nitro\.target/)
})

test('the Swift source stays out of the package unless the config says true', () => {
  expect(parseConfig({ ...base, swiftpm: { product: 'CalcCore' } }).swiftpm).toEqual({ product: 'CalcCore', source: false })
  expect(parseConfig({ ...base, swiftpm: { product: 'CalcCore', source: true } }).swiftpm?.source).toBe(true)
  expect(() => parseConfig({ ...base, swiftpm: { product: 'CalcCore', source: 'yes' } })).toThrow('swiftpm.source must be true or false')
})

test('nitro needs the swiftpm target with its source, which the app compiles', () => {
  expect(() => parseConfig({ ...base, nitro: { target: 'CalcCore' } })).toThrow(/swiftpm/)
  expect(() => parseConfig({ ...base, swiftpm: { product: 'CalcCore' }, nitro: { target: 'CalcCore' } })).toThrow(/swiftpm.*"source": true/)
})

test('nitro is skipped, with the flag named, unless experimental', () => {
  const config = parseConfig({ ...base, swiftpm: { product: 'CalcCore', source: true }, nitro: { target: 'CalcCore' } })
  const stable = selectTargets(config, { experimental: false })
  expect(stable.targets).toEqual(['wasm', 'swiftpm'])
  expect(stable.skipped).toEqual([{ target: 'nitro', reason: expect.stringContaining('--experimental') }])
  expect(selectTargets(config, { experimental: true }).targets).toEqual(['wasm', 'swiftpm', 'nitro'])
})

test('android can name the C++ header directories its Swift header depends on', () => {
  const android = { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28, include: ['Sources/CalcCxxSupport/include'] }
  expect(parseConfig({ ...base, android }).android?.include).toEqual(['Sources/CalcCxxSupport/include'])
  expect(() => parseConfig({ ...base, android: { ...android, include: 'Sources' } })).toThrow(/android\.include/)
})

test('the emit block names the facade and the core, and its type prefix defaults to none', () => {
  const base = { name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' } }
  expect(parseConfig({ ...base, emit: { facade: 'CalcJS', core: 'CalcCore', typePrefix: 'JS' } }).emit).toEqual({
    facade: 'CalcJS',
    core: 'CalcCore',
    typePrefix: 'JS',
  })
  expect(parseConfig({ ...base, emit: { facade: 'CalcJS', core: 'CalcCore' } }).emit?.typePrefix).toBe('')
  expect(() => parseConfig({ ...base, emit: { facade: 'CalcJS' } })).toThrow(/emit.core/)
  expect(parseConfig(base).emit).toBeUndefined()
})

test('license is an optional text for package.json', () => {
  expect('license' in parseConfig(base)).toBe(false)
  expect(parseConfig({ ...base, license: 'MIT' }).license).toBe('MIT')
  expect(() => parseConfig({ ...base, license: '' })).toThrow('license must be a non-empty string')
})

test('private is true or false, and any other value is refused rather than read as public', () => {
  expect(parseConfig({ ...base, private: true }).private).toBe(true)
  expect(() => parseConfig({ ...base, private: 'true' })).toThrow(/private must be true or false/)
})
