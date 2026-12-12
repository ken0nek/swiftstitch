import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

export const DOCTOR_HINT = 'Run `swiftstitch doctor` to see which tools are missing and how to install them.'

export interface RunOptions {
  cwd: string
  env?: Record<string, string | undefined>
}

function exited(command: string[], options: RunOptions, stdio: 'inherit' | 'pipe') {
  const env = { ...process.env, ...options.env }
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name]
  const child = spawn(command[0], command.slice(1), {
    cwd: options.cwd,
    env,
    stdio: stdio === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  })
  const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
  child.stdout?.on('data', (chunk: Buffer) => chunks.stdout.push(chunk))
  child.stderr?.on('data', (chunk: Buffer) => chunks.stderr.push(chunk))
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.on('error', (err: NodeJS.ErrnoException) => {
      // Not on ENOENT alone: Node reports a missing `cwd` with the same code.
      const hint = err.code === 'ENOENT' && existsSync(options.cwd) ? `\n${DOCTOR_HINT}` : ''
      reject(new Error(`\`${command.join(' ')}\` could not start (in ${options.cwd}): ${err.message}${hint}`))
    })
    child.on('close', code =>
      resolve({ code, stdout: Buffer.concat(chunks.stdout).toString(), stderr: Buffer.concat(chunks.stderr).toString() }),
    )
  })
}

export async function run(command: string[], options: RunOptions): Promise<void> {
  const { code } = await exited(command, options, 'inherit')
  if (code !== 0) throw new Error(`\`${command.join(' ')}\` exited ${code} (in ${options.cwd})`)
}

export async function capture(command: string[], options: RunOptions): Promise<string> {
  const { code, stdout, stderr } = await exited(command, options, 'pipe')
  if (code !== 0) throw new Error(`\`${command.join(' ')}\` exited ${code} (in ${options.cwd})\n${stdout}${stderr}`)
  return stdout
}
