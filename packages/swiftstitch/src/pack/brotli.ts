import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'

export async function compressedBytes(data: Buffer, quality: number): Promise<number> {
  const compressed = await promisify(brotliCompress)(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  })
  return compressed.length
}

/** The size of `file` after Brotli. `memo` holds the last answer, because quality 11 takes over a second per MB. */
export async function brotliSize(options: {
  file: string
  quality: number
  memo: string
  compress?: (data: Buffer, quality: number) => Promise<number>
}): Promise<number> {
  const { quality, memo, compress = compressedBytes } = options
  const data = await readFile(options.file)
  // The library's version is in the key because another version can compress to another size.
  const key = [createHash('sha256').update(data).digest('hex'), quality, process.versions.brotli].join(' ')
  const known = await readFile(memo, 'utf8')
    .then(text => JSON.parse(text) as { key?: unknown; bytes?: unknown })
    .catch(() => undefined)
  if (known?.key === key && typeof known.bytes === 'number') return known.bytes

  const bytes = await compress(data, quality)
  await mkdir(dirname(memo), { recursive: true })
    .then(() => writeFile(memo, JSON.stringify({ key, bytes })))
    .catch(() => undefined)
  return bytes
}
