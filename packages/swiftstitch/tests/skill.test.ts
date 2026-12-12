import { test, expect } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { uncheckedNotice } from '../src/pack/checks'

const root = join(import.meta.dirname, '..')
const cli = join(root, 'src/cli.ts')
const skillFile = join(root, 'skills/swiftstitch/SKILL.md')
const skill = await readFile(skillFile, 'utf8')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

async function run(args: string[], cwd: string, env = process.env) {
  const proc = Bun.spawn([process.execPath, cli, ...args], { cwd, env, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

async function inEmptyDirectory(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'swiftstitch-skill-'))
  try {
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('--skill prints the packed file, from any directory', async () => {
  expect(manifest.files).toContain('skills/')
  await inEmptyDirectory(async dir => {
    expect(await run(['--skill'], dir)).toEqual({ stdout: skill, stderr: '', code: 0 })
  })
})

test('the skill has the Agent Skills form: a name that is its directory, and a description', () => {
  const frontmatter = skill.match(/^---\n([^]*?)\n---\n/)?.[1] ?? ''
  const fields = Object.fromEntries(frontmatter.split('\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]))
  expect(Object.keys(fields)).toEqual(['name', 'description'])
  expect(fields.name).toBe(basename(dirname(skillFile)))
  expect(fields.description.length).toBeLessThanOrEqual(1024)
  expect(fields.description).not.toMatch(/: |^['"]/)
})

const commands = [...skill.matchAll(/^```sh\n([^]*?)^```/gm)].flatMap(block => block[1].trim().split('\n'))

test('the skill runs each command it teaches', () => {
  expect(new Set(commands.map(command => command.split(' ')[2]))).toEqual(new Set(['doctor', 'init', 'pack', 'verify']))
})

test('the notice the skill tells an agent to look for is the one pack prints', () => {
  expect(uncheckedNotice(['move: `to` is an enum'])).toContain('the integer checks do not cover these')
  expect(skill.replace(/\s+/g, ' ')).toContain('the integer checks do not cover these')
})

test('the CLI accepts every command and flag in the skill', async () => {
  const flags = [...new Set([...skill.matchAll(/`(--[a-z-]+)/g)].map(match => match[1]))].filter(flag => flag !== '--skill')
  const usage = (await run(['--help'], root)).stdout
  for (const flag of flags) expect({ flag, inUsage: usage.includes(flag) }).toEqual({ flag, inUsage: true })

  await inEmptyDirectory(async dir => {
    await Promise.all(
      commands.map(async command => {
        const [npx, tool, ...args] = command.split(' ')
        expect([npx, tool]).toEqual(['npx', 'swiftstitch'])
        // Not the caller's PATH: `doctor` would then run the Swift and the Xcode of this machine.
        const { code } = await run(args, dir, { PATH: dir, HOME: dir })
        expect({ command, refused: code === 2 }).toEqual({ command, refused: false })
      }),
    )
  })
})

test('the skill names only files the repository has', async () => {
  const runbook = await readFile(join(root, 'RUNBOOK.md'), 'utf8')
  for (const heading of ['What the package must have', 'Experimental targets']) {
    expect(skill.replace(/\s+/g, ' ')).toContain(heading)
    expect(runbook).toContain(`## ${heading}`)
  }
})
