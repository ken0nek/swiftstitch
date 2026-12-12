import { test, expect, beforeEach, afterEach } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { consumerScratchPath, withConsumerScratch } from '../src/verify/scratch'

let packageDir: string
let kept: string
let fresh: string

beforeEach(async () => {
  packageDir = await mkdtemp(join(tmpdir(), 'swiftstitch-scratch-'))
  kept = consumerScratchPath(packageDir)
  fresh = join(packageDir, 'fresh')
})

afterEach(async () => {
  await rm(packageDir, { recursive: true, force: true })
})

const write = async (path: string) => {
  await mkdir(join(kept, path, '..'), { recursive: true })
  await writeFile(join(kept, path), '')
}
const remaining = (paths: string[]) => paths.filter(path => existsSync(join(kept, path)))

test('a run starts with the SDK modules and the checkouts of the last one, and nothing built from a package', async () => {
  const reused = ['checkouts/Dep/Package.swift', 'repositories/Dep/HEAD', 'workspace-state.json', 'out/ModuleCache.noindex/a.pcm', 'out/SDKExplicitPrecompiledModules/b.swiftmodule']
  const built = ['out/Products/Debug/Old.swiftmodule', 'out/Intermediates.noindex/Calc.build/a.o', 'out/v5/build.db', 'out/a-later-swift-writes-this', 'arm64-apple-macosx/debug/Consumer', 'plugins/tool']
  for (const path of [...reused, ...built]) await write(path)

  await withConsumerScratch(packageDir, fresh, async scratch => {
    expect(scratch).toBe(kept)
    expect(remaining(reused)).toEqual(reused)
    expect(remaining(built)).toEqual([])
  })
})

test('a second verify of the same package builds in a folder of its own while the first one runs', async () => {
  await withConsumerScratch(packageDir, fresh, async first => {
    await write('out/Products/Debug/Consumer')
    await withConsumerScratch(packageDir, fresh, async second => {
      expect([first, second]).toEqual([kept, fresh])
    })
    expect(remaining(['out/Products/Debug/Consumer'])).toHaveLength(1)
  })
  await withConsumerScratch(packageDir, fresh, async scratch => expect(scratch).toBe(kept))
})

test('a verify that failed or was killed does not hold the folder', async () => {
  await expect(withConsumerScratch(packageDir, fresh, () => Promise.reject(new Error('build failed')))).rejects.toThrow('build failed')
  const gone = Bun.spawn(['true'])
  await gone.exited
  await symlink(String(gone.pid), `${kept}.lock`)
  await withConsumerScratch(packageDir, fresh, async scratch => expect(scratch).toBe(kept))
})

test('where the package cannot hold the folder, the run uses its own', async () => {
  await writeFile(join(packageDir, '.build'), 'not a directory')
  await withConsumerScratch(packageDir, fresh, async scratch => expect(scratch).toBe(fresh))
})
