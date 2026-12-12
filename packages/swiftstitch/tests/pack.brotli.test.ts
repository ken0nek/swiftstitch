import { test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'
import { brotliSize, compressedBytes } from '../src/pack/brotli'

let dir: string
let module: string
let memo: string
let compressions: number

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'swiftstitch-brotli-'))
  module = join(dir, 'App.wasm')
  memo = join(dir, '.build/swiftstitch-brotli.json')
  compressions = 0
  await writeFile(module, 'wasm '.repeat(1000))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const counted = async (data: Buffer, quality: number) => {
  compressions++
  return compressedBytes(data, quality)
}
const size = () => brotliSize({ file: module, quality: 11, memo, compress: counted })

test('a module is compressed once, and packing the same bytes again reads the size', async () => {
  const expected = brotliCompressSync(await readFile(module), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length
  expect([await size(), await size(), await size()]).toEqual([expected, expected, expected])
  expect(compressions).toBe(1)
})

test('a module with other bytes is compressed, also when its size is the same', async () => {
  const before = await size()
  await writeFile(module, 'msaw '.repeat(999) + 'other')
  const after = await size()
  expect(compressions).toBe(2)
  expect(after).not.toBe(before)
})

test('a size measured at another quality is not used', async () => {
  await brotliSize({ file: module, quality: 5, memo, compress: counted })
  await size()
  expect(compressions).toBe(2)
})

test('a damaged or unwritable memo costs a compression, not the pack', async () => {
  const expected = await size()
  await writeFile(memo, '{"key":')
  expect(await size()).toBe(expected)
  expect(compressions).toBe(2)
  const unwritable = join(module, 'memo.json')
  expect(await brotliSize({ file: module, quality: 11, memo: unwritable, compress: counted })).toBe(expected)
})
