import { test, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveNitrogen } from '../src/pack/nitro'
import manifest from '../package.json'

test('the nitrogen that runs is the one pinned by exact version', () => {
  const nitrogen = resolveNitrogen()
  expect(manifest.dependencies.nitrogen).toBe(nitrogen.version)
  expect(nitrogen.version).toMatch(/^1\./)
  expect(existsSync(nitrogen.bin)).toBe(true)
})

test('nitrogen comes with the nitro-core a spec imports from', () => {
  const { nitroCoreDir, version } = resolveNitrogen()
  expect(require(join(nitroCoreDir, 'package.json')).version).toBe(version)
})
