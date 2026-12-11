import { test, expect } from 'bun:test'
import { swiftpmRunCommand } from '../src/verify/consumers'
import { formatResults, settle, swiftRuntimeLinkFlags, verified, type RuntimeResult } from '../src/verify'
import { NO_BROWSER_NOTE } from '../src/verify/browser'

test('a consumer that throws becomes a failed row, and the rows before it are kept', async () => {
  const results: RuntimeResult[] = []
  await settle(results, 'node', async () => ({ runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] }))
  await settle(results, 'swiftpm', async () => {
    throw new Error('`swift run Consumer` exited 1 (in /tmp/consumer)\nmain.swift:3:1: error: cannot find \'ad\' in scope\nerror: Build failed')
  })
  await settle(results, 'android-arm64', async () => ({ runtime: 'android-arm64', status: 'linked', note: 'linked' }))

  expect(results.map(result => [result.runtime, result.status])).toEqual([
    ['node', 'ok'],
    ['swiftpm', 'failed'],
    ['android-arm64', 'linked'],
  ])
  expect(verified(results)).toBe(false)
})

test('a failed row prints as failed with what the consumer printed, under the rows that passed', async () => {
  const results: RuntimeResult[] = []
  await settle(results, 'node', async () => ({ runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] }))
  await settle(results, 'swiftpm', async () => {
    throw new Error("main.swift:3:1: error: cannot find 'ad' in scope\nerror: Build failed")
  })

  const lines = formatResults(results).split('\n')
  expect(lines[0]).toMatch(/^node\s+ok  1\/1 cases$/)
  expect(lines[1]).toMatch(/^swiftpm\s+failed  the consumer did not report$/)
  expect(lines[2]).toBe("  main.swift:3:1: error: cannot find 'ad' in scope")
  expect(lines[3]).toBe('  error: Build failed')
})

test('the SwiftPM consumer runs without --quiet, which hides why a build failed', () => {
  expect(swiftpmRunCommand()).toEqual(['swift', 'run', 'Consumer'])
})

test('a browser row with no browser to run in prints as skipped with the reason, and is not a pass', () => {
  const results: RuntimeResult[] = [
    { runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] },
    { runtime: 'browser', status: 'skipped', note: NO_BROWSER_NOTE },
  ]
  const lines = formatResults(results).split('\n')
  expect(lines[1]).toMatch(/^browser\s+skipped  no Chrome, Chromium or Edge found; set SWIFTSTITCH_BROWSER=/)
  expect(lines[1]).not.toContain('ok')
})

test('the Android consumer links the packed Swift standard library, which a swift::Array in C++ refers to', () => {
  expect(swiftRuntimeLinkFlags(['libCalcCxx.so', 'libswiftCore.so', 'libswift_Concurrency.so'])).toEqual(['-lswiftCore'])
  expect(swiftRuntimeLinkFlags(['libCalcCxx.so'])).toEqual([])
})
