import { mkdir, readdir, readlink, rm, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Not a list of what to delete: a folder a later Swift adds would then be kept, and with it a module
// the package no longer builds, which hides a dependency its manifest does not declare.
const KEPT = new Set(['CACHEDIR.TAG', 'artifacts', 'checkouts', 'prebuilts', 'repositories', 'workspace-state.json', 'out'])
const KEPT_IN_OUT = new Set(['ModuleCache.noindex', 'SDKExplicitPrecompiledModules', 'SDKStatCaches.noindex'])

export function consumerScratchPath(packageDir: string): string {
  return join(packageDir, '.build/swiftstitch-verify')
}

async function dropAllBut(kept: Set<string>, dir: string): Promise<void> {
  const entries = await readdir(dir).catch(() => [])
  await Promise.all(entries.filter(entry => !kept.has(entry)).map(entry => rm(join(dir, entry), { recursive: true, force: true })))
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Not left to SwiftPM's own lock: it is released before the built program starts, so a second
// `verify` could replace the program this one is about to run.
async function claim(lock: string): Promise<boolean> {
  try {
    await mkdir(dirname(lock), { recursive: true })
    const holder = Number(await readlink(lock).catch(() => ''))
    if (holder > 0) {
      if (isRunning(holder)) return false
      await rm(lock, { force: true })
    }
    // Not a file with the pid in it: another process could read it before the pid is written.
    await symlink(String(process.pid), lock)
    return true
  } catch {
    return false
  }
}

/**
 * Runs `body` with the build folder the SwiftPM consumer of this package keeps between runs, emptied of
 * everything compiled from a package. While another `verify` uses that folder, `body` gets `fresh`.
 */
export async function withConsumerScratch<T>(packageDir: string, fresh: string, body: (scratch: string) => Promise<T>): Promise<T> {
  const scratch = consumerScratchPath(packageDir)
  const lock = `${scratch}.lock`
  if (!(await claim(lock))) return body(fresh)
  try {
    await dropAllBut(KEPT, scratch)
    await dropAllBut(KEPT_IN_OUT, join(scratch, 'out'))
    return await body(scratch)
  } finally {
    await rm(lock, { force: true })
  }
}
