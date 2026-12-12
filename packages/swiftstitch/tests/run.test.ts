import { test, expect } from 'bun:test'
import { capture, run } from '../src/run'

test('capture returns stdout and passes the environment, with an undefined name unset', async () => {
  process.env.SWIFTSTITCH_UNSET_ME = 'set'
  const out = await capture(['sh', '-c', 'echo "$A:${SWIFTSTITCH_UNSET_ME-unset}"'], {
    cwd: '/',
    env: { A: 'a', SWIFTSTITCH_UNSET_ME: undefined },
  })
  delete process.env.SWIFTSTITCH_UNSET_ME
  expect(out).toBe('a:unset\n')
})

test('a non-zero exit throws with the output', async () => {
  await expect(capture(['sh', '-c', 'echo out; echo err >&2; exit 3'], { cwd: '/' })).rejects.toThrow(/exited 3 \(in \/\)\nout\nerr/)
  await expect(run(['sh', '-c', 'exit 4'], { cwd: '/' })).rejects.toThrow('exited 4')
})

test('a command that is not there rejects', async () => {
  await expect(capture(['swiftstitch-no-such-command'], { cwd: '/' })).rejects.toThrow('swiftstitch-no-such-command')
  await expect(run(['swiftstitch-no-such-command'], { cwd: '/' })).rejects.toThrow('swiftstitch-no-such-command')
})

test('capture holds more output than one pipe buffer', async () => {
  const out = await capture(['sh', '-c', 'head -c 3000000 /dev/zero | tr "\\0" x'], { cwd: '/' })
  expect(out.length).toBe(3_000_000)
})

test('a missing command points at doctor, and a missing directory does not', async () => {
  await expect(capture(['swiftstitch-no-such-command'], { cwd: '/' })).rejects.toThrow('swiftstitch doctor')
  const error = await capture(['sh', '-c', 'true'], { cwd: '/swiftstitch-no-such-directory' }).catch((err: Error) => err)
  expect((error as Error).message).not.toContain('swiftstitch doctor')
})
