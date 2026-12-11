export interface RunOptions {
  cwd: string
  env?: Record<string, string | undefined>
}

/** Runs a command with its output shown; throws on a non-zero exit. */
export async function run(command: string[], options: RunOptions): Promise<void> {
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const exitCode = await proc.exited
  if (exitCode !== 0) throw new Error(`\`${command.join(' ')}\` exited ${exitCode} (in ${options.cwd})`)
}

/** Runs a command and returns its stdout; throws with stdout and stderr on a non-zero exit. */
export async function capture(command: string[], options: RunOptions): Promise<string> {
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()])
  if (exitCode !== 0) {
    throw new Error(`\`${command.join(' ')}\` exited ${exitCode} (in ${options.cwd})\n${stdout}${stderr}`)
  }
  return stdout
}
