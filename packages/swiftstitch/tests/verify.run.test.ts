import { expect, setDefaultTimeout, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture } from '../src/run'

setDefaultTimeout(60_000)

const CASES = 2000
const cli = join(import.meta.dirname, '../src/cli.ts')

// Node, not Bun: an install runs the CLI there. The pipes of a shell, not the ones `spawn` makes: through those Node cuts nothing.
async function onNode(args: string[], options: { cwd: string; env?: Record<string, string> }): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const script = '{ node "$@" 2>&3 | cat >stdout.txt; exit "${PIPESTATUS[0]}"; } 3>&1 | cat >stderr.txt; exit "${PIPESTATUS[0]}"'
  const child = spawn('bash', ['-c', script, 'bash', cli, ...args], { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: 'ignore' })
  const code = await new Promise<number | null>(resolve => child.on('close', resolve))
  const [stdout, stderr] = await Promise.all(['stdout.txt', 'stderr.txt'].map(file => readFile(join(options.cwd, file), 'utf8')))
  return { stdout, stderr, code }
}

async function withTarball(body: (dirs: { root: string; tarball: string }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-verify-run-'))
  try {
    const source = join(root, 'source')
    await mkdir(source)
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'hello', version: '0.1.0', type: 'module', exports: './node.js' }))
    await writeFile(join(source, 'node.js'), 'export const init = async () => ({ exports: { greet: name => `Hello, ${name}` } })\n')
    await writeFile(join(source, 'swiftstitch-pack.json'), JSON.stringify({ name: 'hello', version: '0.1.0', targets: { wasm: {} } }))
    await capture(['npm', 'pack', '--pack-destination', root], { cwd: source })
    await body({ root, tarball: join(root, 'hello-0.1.0.tgz') })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('a failing verify writes its whole report to a pipe, as JSON and as text, and exits 1', async () => {
  await withTarball(async ({ root, tarball }) => {
    await mkdir(join(root, 'verify'))
    await writeFile(
      join(root, 'verify/cases.mjs'),
      `export const run = api => Object.fromEntries(Array.from({ length: ${CASES} }, (_, i) => ['case' + i, api.greet('x'.repeat(40))]))\n`,
    )
    await writeFile(join(root, 'verify/expected.json'), JSON.stringify(Object.fromEntries(Array.from({ length: CASES }, (_, i) => [`case${i}`, 'wrong']))))
    const env = { SWIFTSTITCH_BROWSER: join(root, 'no-browser') }

    const json = await onNode(['verify', tarball, '--json'], { cwd: root, env })
    expect(json.code).toBe(1)
    expect(json.stdout.length).toBeGreaterThan(65_536)
    const [node] = JSON.parse(json.stdout)
    expect({ runtime: node.runtime, failing: node.failing.length }).toEqual({ runtime: 'node', failing: CASES })

    const text = await onNode(['verify', tarball], { cwd: root, env })
    expect(text.code).toBe(1)
    expect(text.stdout.split('\n').filter(line => line.startsWith('  case'))).toHaveLength(CASES)
    expect(text.stdout).toContain('SWIFTSTITCH_BROWSER names')
  })
})

test('an error longer than a pipe holds arrives whole on stderr, and the command exits 1', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swiftstitch-verify-run-'))
  try {
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'swiftstitch.json'), JSON.stringify({ name: 'hello', version: '0.1.0', wasm: { product: 'HelloWasm' } }))
    await writeFile(join(root, 'bin/swift'), `#!/bin/sh\nexec node -e "process.stdout.write('line\\\\n'.repeat(40000) + 'the last line', () => { process.exitCode = 1 })"\n`, { mode: 0o755 })
    const { code, stderr } = await onNode(['pack'], { cwd: root, env: { PATH: `${join(root, 'bin')}:${process.env.PATH}` } })
    expect({ code, whole: stderr.endsWith('the last line\n') }).toEqual({ code: 1, whole: true })
    expect(stderr.length).toBeGreaterThan(200_000)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
