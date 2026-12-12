import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkSize } from '../../../scripts/check-size'
import { capture } from '../src/run'

const script = join(import.meta.dir, '../../../scripts/check-size.ts')
const sizes = { calc: { linked: 1_000_000, 'wasm-opt': 500_000 } }
const record = (bytes: number, wasmOpt: string | null = null) => ({ targets: { wasm: { wasmOpt, brotli: { quality: 11, bytes } } } })

test('a module may grow by one percent, and one byte more fails', () => {
  expect(checkSize('calc', record(1_000_000), sizes).ok).toBe(true)
  expect(checkSize('calc', record(1_010_000), sizes).ok).toBe(true)
  const grown = checkSize('calc', record(1_010_001), sizes)
  expect(grown.ok).toBe(false)
  expect(grown.line).toContain('1,010,001')
  expect(grown.line).toContain('1,000,000')
  expect(grown.line).toContain('scripts/module-sizes.json')
})

test('a smaller module passes', () => {
  expect(checkSize('calc', record(900_000), sizes)).toMatchObject({ ok: true })
})

test('a module wasm-opt ran on is held to the size of one it ran on', () => {
  expect(checkSize('calc', record(500_000, 'wasm-opt version 132'), sizes).ok).toBe(true)
  expect(checkSize('calc', record(900_000, 'wasm-opt version 132'), sizes).ok).toBe(false)
})

test('a tarball packed without --brotli, and a package with no recorded size, are errors and not a pass', () => {
  expect(() => checkSize('calc', { targets: { wasm: { wasmOpt: null } } }, sizes)).toThrow('--brotli')
  expect(() => checkSize('other', record(1), sizes)).toThrow('other')
})

test('the script reads the record out of the tarball and exits 1 on a module that grew', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-size-'))
  try {
    await mkdir(join(dir, 'package'))
    const run = async (bytes: number) => {
      await writeFile(join(dir, 'package/swiftstitch-pack.json'), JSON.stringify(record(bytes)))
      await capture(['tar', '-czf', 'calc.tgz', 'package'], { cwd: dir })
      return capture(['bun', script, 'calc', join(dir, 'calc.tgz')], { cwd: dir })
    }
    expect(await run(1)).toContain('calc')
    await expect(run(100_000_000)).rejects.toThrow('exited 1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
