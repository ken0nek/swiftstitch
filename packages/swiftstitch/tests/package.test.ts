import { test, expect } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture } from '../src/run'

const root = join(import.meta.dirname, '..')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

const spawn = async (args: string[], cwd?: string) => {
  const proc = Bun.spawn(['bun', join(root, 'src/cli.ts'), ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

test('what an install runs is JavaScript, so Node runs it from node_modules', () => {
  for (const target of Object.values<string>(manifest.bin)) expect(target).not.toEndWith('.ts')
  expect(manifest.main).not.toEndWith('.ts')
  expect(manifest.files).not.toContain('src/')
})

test('an install asks for Node only, and goes out under the next tag', () => {
  expect(manifest.engines).toEqual({ node: '>=24' })
  expect(manifest.publishConfig).toEqual({ tag: 'next' })
})

test('the code an install runs calls nothing only Bun provides', async () => {
  const sources = (await readdir(join(root, 'src'), { recursive: true })).filter(path => path.endsWith('.ts'))
  expect(sources).toContain('cli.ts')
  for (const path of sources) {
    const source = await readFile(join(root, 'src', path), 'utf8')
    expect({ path, bun: source.match(/\bBun\.|['"]bun:|import\.meta\.dir\b/g) }).toEqual({ path, bun: null })
  }
})

test('every relative import in src names its .ts file, so the published types resolve under nodenext', async () => {
  const sources = (await readdir(join(root, 'src'), { recursive: true })).filter(path => path.endsWith('.ts'))
  for (const path of sources) {
    const source = await readFile(join(root, 'src', path), 'utf8')
    const bare = [...source.matchAll(/^(?:(?:import|export)\b[^'"\n]*|\} )from '(\.{1,2}\/[^']*)'/gm)].map(m => m[1]).filter(spec => !/\.(ts|mjs|js)$|\$\{/.test(spec))
    expect({ path, bare }).toEqual({ path, bare: [] })
  }
})

test('the built CLI starts with a node shebang and runs on Node', async () => {
  await capture(['bun', 'run', 'build'], { cwd: root })
  const cli = await readFile(join(root, manifest.bin.swiftstitch), 'utf8')
  expect(cli.split('\n')[0]).toBe('#!/usr/bin/env node')
  expect(cli).not.toMatch(/\bBun\.|['"]bun:/)
  const usage = await capture(['node', manifest.bin.swiftstitch, 'pack', '--help'], { cwd: root }).catch((err: Error) => err.message)
  expect(usage).toContain('swiftstitch pack [--package-dir')
  const library = await capture(['node', '--input-type=module', '-e', `const m = await import('./${manifest.main}'); console.log(typeof m.runPack, typeof m.runVerify)`], { cwd: root })
  expect(library.trim()).toBe('function function')
}, 60_000)

test('--help and -h print the usage to stdout and exit 0; no command or an unknown one exits 2', async () => {
  await Promise.all(
    ['--help', '-h'].map(async flag => {
      const help = await spawn([flag])
      expect({ flag, code: help.code, stderr: help.stderr }).toEqual({ flag, code: 0, stderr: '' })
      expect(help.stdout).toContain('swiftstitch pack [--package-dir')
    }),
  )
  await Promise.all(
    [[], ['nope']].map(async args => {
      const { stdout, stderr, code } = await spawn(args)
      expect({ args, code, stdout }).toEqual({ args, code: 2, stdout: '' })
      expect({ args, lines: stderr.trimEnd().split('\n').length, help: stderr.includes('swiftstitch --help') }).toEqual({ args, lines: 1, help: true })
    }),
  )
})

test('every subcommand takes --help and -h: usage on stdout, exit 0, no work started', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-help-'))
  try {
    await Promise.all(
      ['doctor', 'init', 'pack', 'verify', 'emit']
        .flatMap(command => [[command, '--help'], [command, '-h']])
        .map(async args => {
          const { stdout, stderr, code } = await spawn(args, cwd)
          expect({ args, code, stderr, usage: stdout.includes('swiftstitch pack [--package-dir') }).toEqual({ args, code: 0, stderr: '', usage: true })
        }),
    )
    expect(await readdir(cwd)).toEqual([])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('a usage error prints one line on stderr and exits 2, whatever the command', async () => {
  const cases: Record<string, string[]> = {
    'doctor --nope': ['doctor', '--nope'],
    'init --nope': ['init', '--nope'],
    'pack --nope': ['pack', '--nope'],
    'emit --nope': ['emit', '--nope'],
    'verify --nope': ['verify', 't.tgz', '--nope'],
    'doctor extra': ['doctor', 'extra'],
    'pack extra': ['pack', 'extra'],
    'verify without a tarball': ['verify'],
    'verify with two tarballs': ['verify', 'a.tgz', 'b.tgz'],
    'a flag that takes a boolean given a value': ['pack', '--experimental=yes'],
  }
  await Promise.all(
    Object.entries(cases).map(async ([name, args]) => {
      const { stdout, stderr, code } = await spawn(args)
      expect({ name, code, stdout, lines: stderr.trimEnd().split('\n').length }).toEqual({ name, code: 2, stdout: '', lines: 1 })
      expect({ name, help: stderr.includes('--help') }).toEqual({ name, help: true })
    }),
  )
})

test('a flag given without its value is a usage error, not a silent undefined', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-value-'))
  try {
    const flags: Record<string, string[]> = {
      init: ['--package-dir', '--product'],
      pack: ['--package-dir', '--out', '--wasm-sdk', '--android-sdk'],
      verify: ['--package-dir', '--device', '--simulator', '--react-native-app'],
      emit: ['--package-dir'],
    }
    const runs = Object.entries(flags).flatMap(([command, names]) =>
      names.map(flag => ({ flag, args: command === 'verify' ? [command, 't.tgz', flag] : [command, flag] })),
    )
    await Promise.all(
      [...runs, { flag: '--out', args: ['pack', '--out', '--experimental'] }].map(async ({ flag, args }) => {
        const { stderr, code } = await spawn(args, cwd)
        expect({ args, code, names: stderr.includes(flag) }).toEqual({ args, code: 2, names: true })
      }),
    )
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('--flag=value is the same as --flag value', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-equals-'))
  try {
    const missing = join(cwd, 'missing')
    const [spaced, joined, dry] = await Promise.all([
      spawn(['pack', '--package-dir', missing, '--out', cwd]),
      spawn(['pack', `--package-dir=${missing}`, `--out=${cwd}`]),
      spawn(['init', `--package-dir=${missing}`, '--product=X', '--dry-run']),
    ])
    expect(spaced.code).toBe(1)
    expect(spaced.stderr).toContain(missing)
    expect(joined).toEqual(spaced)
    expect({ code: dry.code, usage: dry.stderr.includes('--help') }).toEqual({ code: 1, usage: false })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('--version prints the package version and exits 0', async () => {
  const { stdout, stderr, code } = await spawn(['--version'])
  expect({ stdout, stderr, code }).toEqual({ stdout: `${manifest.version}\n`, stderr: '', code: 0 })
})

test('a JSON file with a mistake in it is named in the error', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-json-'))
  try {
    await writeFile(join(cwd, 'swiftstitch.json'), '{ "name": "hello", }')
    const pack = await spawn(['pack', '--package-dir', cwd])
    expect({ code: pack.code, names: pack.stderr.includes(join(cwd, 'swiftstitch.json')) }).toEqual({ code: 1, names: true })
    await mkdir(join(cwd, 'verify'))
    await writeFile(join(cwd, 'verify/expected.json'), '{ "greet": "Hello, npm", }')
    const verify = await spawn(['verify', 't.tgz', '--package-dir', cwd])
    expect({ code: verify.code, names: verify.stderr.includes(join(cwd, 'verify/expected.json')) }).toEqual({ code: 1, names: true })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('pack and verify outside a package say what to run, in one line', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-nowhere-'))
  try {
    const pack = await spawn(['pack'], cwd)
    expect({ code: pack.code, lines: pack.stderr.trimEnd().split('\n').length, next: pack.stderr.includes('swiftstitch init') && pack.stderr.includes('--package-dir') }).toEqual({ code: 1, lines: 1, next: true })
    const verify = await spawn(['verify', 't.tgz'], cwd)
    expect({ code: verify.code, lines: verify.stderr.trimEnd().split('\n').length, raw: verify.stderr.includes('ENOENT'), next: verify.stderr.includes('--package-dir') && verify.stderr.includes('RUNBOOK.md') }).toEqual({ code: 1, lines: 1, raw: false, next: true })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('verify with a tarball path that has no file says so in one line, and npm does not run', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'swiftstitch-notarball-'))
  try {
    await mkdir(join(cwd, 'verify'))
    await writeFile(join(cwd, 'verify/expected.json'), '{}')
    await writeFile(join(cwd, 'verify/cases.mjs'), 'export const run = () => ({})\n')
    const tarball = join(cwd, 'out/hello-0.1.1.tgz')
    const { stdout, stderr, code } = await spawn(['verify', tarball], cwd)
    expect({ code, stdout, lines: stderr.trimEnd().split('\n').length, names: stderr.includes(tarball), npm: stderr.includes('npm ') }).toEqual({ code: 1, stdout: '', lines: 1, names: true, npm: false })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
