import { existsSync } from 'node:fs'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const stampFile = (packageDir: string) => join(packageDir, '.build/swiftstitch-last-pack')

// The skeleton and the Wasm are not rewritten when a rebuild changes nothing, so their
// times cannot say whether a pack came after an edit.
export async function recordPack(packageDir: string): Promise<void> {
  const file = stampFile(packageDir)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, '')
}

export async function packedAt(packageDir: string): Promise<number | undefined> {
  return stat(stampFile(packageDir)).then(
    info => info.mtimeMs,
    () => undefined,
  )
}

export async function newestSwiftSource(dir: string): Promise<{ path: string; mtimeMs: number } | undefined> {
  if (!existsSync(dir)) return undefined
  let newest: { path: string; mtimeMs: number } | undefined
  for (const entry of await readdir(dir, { recursive: true })) {
    if (!entry.endsWith('.swift')) continue
    // Not left to throw: `readdir` also lists a link that points at nothing, such as an editor's lock file.
    const mtimeMs = await stat(join(dir, entry)).then(
      info => info.mtimeMs,
      () => undefined,
    )
    if (mtimeMs === undefined) continue
    if (!newest || mtimeMs > newest.mtimeMs) newest = { path: join(dir, entry), mtimeMs }
  }
  return newest
}
