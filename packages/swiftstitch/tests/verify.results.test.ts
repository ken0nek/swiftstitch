import { test, expect } from 'bun:test'
import { swiftpmRunCommand } from '../src/verify/consumers'
import { formatResults, formatResultsJson, settle, swiftRuntimeLinkFlags, verified, type RuntimeResult } from '../src/verify'
import { NO_BROWSER_NOTE } from '../src/verify/browser'

test('a consumer that throws becomes a failed row, and the rows beside it are kept', async () => {
  const results = await Promise.all([
    settle('node', async () => ({ runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] })),
    settle('swiftpm', async () => {
      throw new Error('`swift run Consumer` exited 1 (in /tmp/consumer)\nmain.swift:3:1: error: cannot find \'ad\' in scope\nerror: Build failed')
    }),
    settle('android-arm64', async () => ({ runtime: 'android-arm64', status: 'linked', note: 'linked' })),
  ])

  expect(results.map(result => [result.runtime, result.status])).toEqual([
    ['node', 'ok'],
    ['swiftpm', 'failed'],
    ['android-arm64', 'linked'],
  ])
  expect(verified(results)).toBe(false)
})

test('a failed row prints as failed with what the consumer printed, under the rows that passed', async () => {
  const results = [
    await settle('node', async () => ({ runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] })),
    await settle('swiftpm', async () => {
      throw new Error("main.swift:3:1: error: cannot find 'ad' in scope\nerror: Build failed")
    }),
  ]

  const lines = formatResults(results).split('\n')
  expect(lines[0]).toMatch(/^node\s+ok  1\/1 cases$/)
  expect(lines[1]).toMatch(/^swiftpm\s+failed  the consumer did not report$/)
  expect(lines[2]).toBe("  main.swift:3:1: error: cannot find 'ad' in scope")
  expect(lines[3]).toBe('  error: Build failed')
})

test('the SwiftPM consumer runs without --quiet, which hides why a build failed', () => {
  expect(swiftpmRunCommand('/tmp/built')).toEqual(['swift', 'run', '--scratch-path', '/tmp/built', 'Consumer'])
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

test('--json has one object for each row, with the failing cases and no passing ones', () => {
  const results: RuntimeResult[] = [
    { runtime: 'node', status: 'ok', cases: [{ name: 'add', status: 'ok' }] },
    {
      runtime: 'swiftpm',
      status: 'failed',
      cases: [
        { name: 'add', status: 'ok' },
        { name: 'sum', status: 'mismatch', expected: 6, actual: 7 },
        { name: 'evens', status: 'missing', expected: [true] },
        { name: 'extra', status: 'unexpected', actual: null },
      ],
    },
  ]
  expect(JSON.parse(formatResultsJson(results))).toEqual([
    { runtime: 'node', status: 'ok', ok: true, passed: 1, total: 1, failing: [] },
    {
      runtime: 'swiftpm',
      status: 'failed',
      ok: false,
      passed: 1,
      total: 4,
      failing: [
        { name: 'sum', status: 'mismatch', expected: 6, actual: 7 },
        { name: 'evens', status: 'missing', expected: [true] },
        { name: 'extra', status: 'unexpected', actual: null },
      ],
    },
  ])
})

test('--json says why a row ran no case, and never calls it ok', () => {
  const results: RuntimeResult[] = [
    { runtime: 'browser', status: 'skipped', note: NO_BROWSER_NOTE },
    { runtime: 'android-arm64', status: 'linked', note: 'linked' },
    { runtime: 'swiftpm', status: 'failed', error: 'error: Build failed' },
  ]
  expect(JSON.parse(formatResultsJson(results))).toEqual([
    { runtime: 'browser', status: 'skipped', ok: false, passed: 0, total: 0, failing: [], note: NO_BROWSER_NOTE },
    { runtime: 'android-arm64', status: 'linked', ok: false, passed: 0, total: 0, failing: [], note: 'linked' },
    { runtime: 'swiftpm', status: 'failed', ok: false, passed: 0, total: 0, failing: [], error: 'error: Build failed' },
  ])
})
