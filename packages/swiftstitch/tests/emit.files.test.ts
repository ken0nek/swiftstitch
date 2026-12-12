import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emitFiles, runEmit } from '../src/emit'
import { parseConfig } from '../src/pack/config'

const exampleDir = (name: string) => join(import.meta.dir, '../../../example', name)
const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, `fixtures/${name}.BridgeJS.json`), 'utf8'))
const exampleConfig = (name: string) => JSON.parse(readFileSync(join(exampleDir(name), 'swiftstitch.json'), 'utf8'))
const nitroNames = (name: string) => {
  const nitro = JSON.parse(readFileSync(join(exampleDir(name), 'nitro.json'), 'utf8'))
  return { cxxNamespace: nitro.cxxNamespace as string[], moduleName: nitro.apple.moduleName as string }
}
const emitted = (name: string) => emitFiles(fixture(name), parseConfig(exampleConfig(name)), nitroNames(name))

test('writes the Nitro and Android adapter files for the example', () => {
  expect(emitted('calc').map(file => file.path)).toEqual([
    'specs/Calc.nitro.ts',
    'apple/HybridCalc.swift',
    'specs/Counter.nitro.ts',
    'apple/HybridCounter.swift',
    'react-native.js',
    'android/HybridCalc.hpp',
    'android/HybridCalc.cpp',
    'android/HybridCounter.hpp',
    'android/HybridCounter.cpp',
    'Sources/CalcCxx/CalcCxx.swift',
    'Sources/CalcCxxSupport/include/CalcCxxSupport.h',
    'Sources/CalcCxxSupport/CalcCxxSupport.cpp',
  ])
})

test('names every file after the package it is run on, a scoped one too', () => {
  expect(emitted('planner').map(file => file.path)).toEqual([
    'specs/Planner.nitro.ts',
    'apple/HybridPlanner.swift',
    'specs/Agenda.nitro.ts',
    'apple/HybridAgenda.swift',
    'specs/Week.nitro.ts',
    'apple/HybridWeek.swift',
    'specs/Budget.nitro.ts',
    'apple/HybridBudget.swift',
    'react-native.js',
    'android/HybridPlanner.hpp',
    'android/HybridPlanner.cpp',
    'android/HybridAgenda.hpp',
    'android/HybridAgenda.cpp',
    'android/HybridWeek.hpp',
    'android/HybridWeek.cpp',
    'android/HybridBudget.hpp',
    'android/HybridBudget.cpp',
    'Sources/PlanningCxx/PlanningCxx.swift',
    'Sources/PlanningCxxSupport/include/PlanningCxxSupport.h',
    'Sources/PlanningCxxSupport/PlanningCxxSupport.cpp',
  ])
})

for (const name of ['calc', 'planner']) {
  for (const file of emitted(name)) {
    test(`example/${name}/${file.path} is what emit writes`, () => {
      expect(file.contents).toBe(readFileSync(join(exampleDir(name), file.path), 'utf8'))
    })
  }
}

test('writes only the files of a configured target', () => {
  const { nitro: _nitro, ...withoutNitro } = exampleConfig('calc')
  const paths = (config: unknown) => emitFiles(fixture('calc'), parseConfig(config), nitroNames('calc')).map(file => file.path)
  expect(paths(withoutNitro).filter(path => !path.startsWith('Sources/'))).toEqual([])
  const { android: _android, ...withoutAndroid } = exampleConfig('calc')
  expect(paths(withoutAndroid).some(path => path.startsWith('Sources/'))).toBe(false)
})

test('emit is refused without --experimental', async () => {
  await expect(runEmit({ packageDir: exampleDir('calc'), experimental: false })).rejects.toThrow(/experimental.*--experimental/s)
})

test('emit on a package with neither target says it has nothing to write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-emit-'))
  try {
    await writeFile(join(dir, 'swiftstitch.json'), JSON.stringify({ name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' }, emit: { facade: 'CalcJS', core: 'CalcCore' } }))
    await expect(runEmit({ packageDir: dir, experimental: true })).rejects.toThrow('no nitro or android block')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
