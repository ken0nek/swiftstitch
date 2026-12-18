import { test, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAndroidNames, readModuleName, resolveNitrogen } from '../src/pack/nitro'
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

test('a nitro.json with a mistake in it is named as not valid JSON, by both of its readers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-nitro-json-'))
  try {
    await writeFile(join(dir, 'nitro.json'), '{ "cxxNamespace": ["calc"], "apple": { "moduleName": "Calc" }, }')
    for (const read of [readModuleName, readAndroidNames]) {
      const message = await read(dir).then(() => 'no error', (error: Error) => error.message)
      expect({ reader: read.name, names: message.includes(join(dir, 'nitro.json')), valid: /not valid JSON/.test(message) }).toEqual({ reader: read.name, names: true, valid: true })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
