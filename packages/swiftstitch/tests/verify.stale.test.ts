import { expect, setDefaultTimeout, test } from 'bun:test'
import { lutimes, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture } from '../src/run'
import { runVerify, type RuntimeResult } from '../src/verify'

setDefaultTimeout(60_000)

const at = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000)

type Times = { tarball: number; source?: number; deadLink?: number }

async function verifyWith(times: Times): Promise<{ notices: string[]; rows: RuntimeResult[] }> {
  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-verify-stale-'))
  const { SWIFTSTITCH_BROWSER } = process.env
  try {
    const packed = join(root, 'packed')
    await mkdir(packed)
    await writeFile(join(packed, 'package.json'), JSON.stringify({ name: 'hello', version: '0.1.0', type: 'module', exports: './node.js' }))
    await writeFile(join(packed, 'node.js'), 'export const init = async () => ({ exports: { greet: name => `Hello, ${name}` } })\n')
    await writeFile(join(packed, 'swiftstitch-pack.json'), JSON.stringify({ name: 'hello', version: '0.1.0', targets: { wasm: {} } }))
    await capture(['npm', 'pack', '--pack-destination', root], { cwd: packed })
    const tarball = join(root, 'hello-0.1.0.tgz')
    await utimes(tarball, at(times.tarball), at(times.tarball))
    await mkdir(join(root, 'verify'))
    await writeFile(join(root, 'verify/cases.mjs'), "export const run = api => ({ greet: api.greet('npm') })\n")
    await writeFile(join(root, 'verify/expected.json'), JSON.stringify({ greet: 'Hello, npm' }))
    if (times.source !== undefined) {
      const source = join(root, 'Sources/Hello/Nested/Hello.swift')
      await mkdir(join(source, '..'), { recursive: true })
      await writeFile(source, '// library')
      await utimes(source, at(times.source), at(times.source))
    }
    if (times.deadLink !== undefined) {
      const link = join(root, 'Sources/Hello/Nested/.#Hello.swift')
      await symlink('nobody@nowhere.1:1', link)
      await lutimes(link, at(times.deadLink), at(times.deadLink))
    }
    // Not a browser found on the machine: the row would start it. A missing file fails that row at once.
    process.env.SWIFTSTITCH_BROWSER = join(root, 'no-browser')
    const lines: string[] = []
    const rows = await runVerify({ tarball, packageDir: root, experimental: false, log: line => lines.push(line) })
    return { notices: lines, rows }
  } finally {
    if (SWIFTSTITCH_BROWSER === undefined) delete process.env.SWIFTSTITCH_BROWSER
    else process.env.SWIFTSTITCH_BROWSER = SWIFTSTITCH_BROWSER
    await rm(root, { recursive: true, force: true })
  }
}

const noticesWith = async (times: Times) => (await verifyWith(times)).notices

test('verify says when a Swift source is newer than the tarball, with the file and the pack to run', async () => {
  const lines = await noticesWith({ tarball: 10, source: 20 })
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain('Sources/Hello/Nested/Hello.swift is newer than this tarball')
  expect(lines[0]).toContain('`swiftstitch pack`')
})

test('verify says nothing about the age of a tarball that is newer than every Swift source, or of a package with no Sources', async () => {
  expect(await noticesWith({ tarball: 20, source: 10 })).toEqual([])
  expect(await noticesWith({ tarball: 10 })).toEqual([])
})

test('verify still runs its rows when a path under Sources that ends in .swift cannot be read, such as the lock link of an editor', async () => {
  const { notices, rows } = await verifyWith({ tarball: 20, source: 10, deadLink: 30 })
  expect(notices).toEqual([])
  expect(rows.find(row => row.runtime === 'node')?.status).toBe('ok')
})

test('verify still names a newer Swift source beside a path it cannot read', async () => {
  const notices = await noticesWith({ tarball: 10, source: 20, deadLink: 30 })
  expect(notices).toHaveLength(1)
  expect(notices[0]).toContain('Sources/Hello/Nested/Hello.swift')
})
