import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runEmit } from '../src/emit'
import { packedAt, recordPack } from '../src/pack/stamp'

const skeleton = await readFile(join(import.meta.dir, 'fixtures/calc.BridgeJS.json'), 'utf8')
const at = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000)

async function withPackage(
  times: { skeleton: number; facade: number; pack?: number },
  body: (dir: string, warnings: () => string[]) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-stale-'))
  const written: string[] = []
  const error = console.error
  console.error = (...args: unknown[]) => void written.push(args.join(' '))
  try {
    await writeFile(
      join(dir, 'swiftstitch.json'),
      JSON.stringify({ name: 'calc', version: '0.1.0', wasm: { product: 'CalcWasm' }, android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28 }, emit: { facade: 'CalcJS', core: 'CalcCore', typePrefix: 'JS' } }),
    )
    const skeletonFile = join(dir, '.build/wasm/plugins/outputs/calc/CalcJS/destination/BridgeJS/JavaScript/BridgeJS.json')
    await mkdir(join(skeletonFile, '..'), { recursive: true })
    await writeFile(skeletonFile, skeleton)
    await utimes(skeletonFile, at(times.skeleton), at(times.skeleton))
    const facadeFile = join(dir, 'Sources/CalcJS/Nested/CalcJS.swift')
    await mkdir(join(facadeFile, '..'), { recursive: true })
    await writeFile(facadeFile, '// facade')
    await utimes(facadeFile, at(times.facade), at(times.facade))
    if (times.pack !== undefined) {
      await recordPack(dir)
      const stamp = (await packedAt(dir))!
      expect(stamp).toBeGreaterThan(0)
      const file = join(dir, '.build/swiftstitch-last-pack')
      await utimes(file, at(times.pack), at(times.pack))
    }
    await body(dir, () => written.filter(line => line.includes('swiftstitch emit')))
  } finally {
    console.error = error
    await rm(dir, { recursive: true, force: true })
  }
}

test('emit warns, and still writes, when the facade changed after the last pack', async () => {
  await withPackage({ skeleton: 10, facade: 20 }, async (dir, warnings) => {
    const paths = await runEmit({ packageDir: dir, experimental: true })
    expect(paths).toContain('Sources/CalcCxx/CalcCxx.swift')
    expect(warnings()).toHaveLength(1)
    expect(warnings()[0]).toContain('Sources/CalcJS/Nested/CalcJS.swift')
    expect(warnings()[0]).toContain('`swiftstitch pack`')
  })
})

test('emit says nothing when the pack is newer than the facade', async () => {
  await withPackage({ skeleton: 20, facade: 10 }, async (dir, warnings) => {
    await runEmit({ packageDir: dir, experimental: true })
    expect(warnings()).toEqual([])
  })
})

test('a pack that rebuilt nothing still counts as newer than the facade', async () => {
  await withPackage({ skeleton: 10, facade: 20, pack: 30 }, async (dir, warnings) => {
    await runEmit({ packageDir: dir, experimental: true })
    expect(warnings()).toEqual([])
  })
})

test('a facade edited after the last pack warns even when an older pack left a stamp', async () => {
  await withPackage({ skeleton: 10, facade: 40, pack: 30 }, async (dir, warnings) => {
    await runEmit({ packageDir: dir, experimental: true })
    expect(warnings()).toHaveLength(1)
  })
})

test('emit says nothing when it cannot find the facade sources', async () => {
  await withPackage({ skeleton: 10, facade: 20 }, async (dir, warnings) => {
    await rm(join(dir, 'Sources'), { recursive: true })
    await runEmit({ packageDir: dir, experimental: true })
    expect(warnings()).toEqual([])
  })
})
