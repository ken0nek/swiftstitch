import { readdir, readFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

const WASM_MAGIC = Buffer.from('\0asm', 'latin1')
const HEADER_BYTES = 8
const CUSTOM_SECTION = 0

function unsigned(data: Buffer, at: number): { value: number; next: number } {
  let value = 0
  for (let shift = 0, next = at; ; shift += 7) {
    const byte = data[next++]
    value += (byte & 127) * 2 ** shift
    if (byte < 128) return { value, next }
  }
}

// Not a compiler flag that rewrites the paths: SwiftPM passes it to the build tools too, and compiles them again.
export function stripDebugSections(module: Buffer): Buffer {
  if (!module.subarray(0, WASM_MAGIC.length).equals(WASM_MAGIC)) return module
  const kept = [module.subarray(0, HEADER_BYTES)]
  for (let at = HEADER_BYTES; at < module.length; ) {
    const size = unsigned(module, at + 1)
    const end = size.next + size.value
    const name = unsigned(module, size.next)
    const isDebug = module[at] === CUSTOM_SECTION && module.toString('latin1', name.next, name.next + name.value).startsWith('.debug_')
    if (!isDebug) kept.push(module.subarray(at, end))
    at = end
  }
  return Buffer.concat(kept)
}

export function homePaths(candidates: string[] = [homedir(), userInfo().homedir]): string[] {
  // Not one such as /root: it names nobody, and it can stand at the start of a path in anybody's source.
  return [...new Set(candidates)].filter(path => path.split('/').filter(Boolean).length > 1)
}

export async function pathsOfThisComputer(dir: string, homes: readonly string[]): Promise<{ file: string; path: string }[]> {
  const found: { file: string; path: string }[] = []
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  for (const entry of entries.filter(entry => entry.isFile())) {
    const file = join(entry.parentPath, entry.name)
    const contents = await readFile(file)
    for (const home of homes) {
      const at = contents.indexOf(`${home}/`)
      if (at === -1) continue
      const path = contents.toString('utf8', at, at + 300).match(/^[^\p{Cc}"'`<>�]*/u)![0]
      found.push({ file: file.slice(dir.length + 1), path })
      break
    }
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : 1))
}

export async function refusePaths(dir: string, homes: readonly string[] = homePaths()): Promise<void> {
  const found = await pathsOfThisComputer(dir, homes)
  if (found.length === 0) return
  throw new Error(
    [
      'the package would publish a path of your home directory, so there is no tarball:',
      ...found.map(({ file, path }) => `  ${file}: ${path}`),
      'In a module, `#filePath`, or `#file` in Swift 5 mode, puts it there: use `#fileID`. In a source file or a manifest, remove it.',
    ].join('\n'),
  )
}
