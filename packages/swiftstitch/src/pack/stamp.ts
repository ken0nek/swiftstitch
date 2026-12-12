import { mkdir, stat, writeFile } from 'node:fs/promises'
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
