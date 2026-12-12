import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { homePaths, pathsOfThisComputer, refusePaths, stripDebugSections } from '../src/pack/paths'

const leb = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...leb(value >> 7)])
const section = (id: number, body: number[]) => [id, ...leb(body.length), ...body]
const custom = (name: string, body: string) => section(0, [...leb(name.length), ...Buffer.from(name), ...Buffer.from(body)])
const wasm = (...sections: number[][]) => Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()])

const memory = section(5, [1, 0, 1])
const names = custom('name', '')
const producers = custom('producers', '\0')

test('debug sections go, whatever their size, and every other byte stays', () => {
  const long = '/home/someone/project/Sources/A.swift'.repeat(500)
  const linked = wasm(custom('.debug_info', 'x'), memory, custom('.debug_str', long), names, custom('.debug_line', long), producers)
  const stripped = stripDebugSections(linked)
  expect(stripped).toEqual(wasm(memory, names, producers))
  expect(WebAssembly.Module.exports(new WebAssembly.Module(stripped))).toEqual([])
})

test('a module with no debug section is the same bytes', () => {
  const module = wasm(memory, names)
  expect(stripDebugSections(module)).toEqual(module)
})

async function withFiles(files: Record<string, string | Buffer>, body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-paths-'))
  try {
    for (const [path, contents] of Object.entries(files)) {
      await mkdir(join(dir, path, '..'), { recursive: true })
      await writeFile(join(dir, path), contents)
    }
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a home path is found in text and in a binary, and named with its file', async () => {
  await withFiles(
    {
      'wasm/A.wasm': Buffer.concat([Buffer.from([0, 1, 255]), Buffer.from('/home/someone/project/A.swift'), Buffer.from([0, 2])]),
      'swiftpm/a/Package.swift': '.package(path: "/home/someone/other")',
      'android/libswiftCore.so': '/home/build-user/swift/Demangler.cpp',
      'node.js': "import '/home/someoneelse/x'",
    },
    async dir => {
      expect(await pathsOfThisComputer(dir, ['/home/someone'])).toEqual([
        { file: 'swiftpm/a/Package.swift', path: '/home/someone/other' },
        { file: 'wasm/A.wasm', path: '/home/someone/project/A.swift' },
      ])
      await expect(refusePaths(dir, ['/home/someone'])).rejects.toThrow(/wasm\/A\.wasm: \/home\/someone\/project\/A\.swift[^]*#fileID/)
      await refusePaths(dir, ['/home/nobody'])
    },
  )
})

test('the home directory is looked for, and one that names nobody is not', () => {
  expect(homePaths()).toContain(homedir())
  expect(homePaths(['/root', '/', '/home/someone', '/home/someone'])).toEqual(['/home/someone'])
})
