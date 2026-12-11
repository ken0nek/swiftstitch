import { test, expect } from 'bun:test'
import { compareResults, passed } from '../src/verify/compare'

const expected = {
  add: '5',
  scale: { x: 3, y: 6 },
  overflow: { byRuntime: { node: 'RuntimeError: unreachable', swiftpm: 2147483648 } },
}

test('a plain expected value applies to every runtime', () => {
  const rows = compareResults({ add: '5' }, { add: '5' }, 'node')
  expect(rows).toEqual([{ name: 'add', status: 'ok' }])
  expect(passed(rows)).toBe(true)
})

test('values compare structurally, whatever the key order', () => {
  const rows = compareResults({ scale: { x: 3, y: 6 } }, { scale: { y: 6, x: 3 } }, 'swiftpm')
  expect(passed(rows)).toBe(true)
})

test('a known difference is expected per runtime', () => {
  const actualNode = { add: '5', scale: { x: 3, y: 6 }, overflow: 'RuntimeError: unreachable' }
  const actualSwift = { add: '5', scale: { x: 3, y: 6 }, overflow: 2147483648 }
  expect(passed(compareResults(expected, actualNode, 'node'))).toBe(true)
  expect(passed(compareResults(expected, actualSwift, 'swiftpm'))).toBe(true)
  expect(passed(compareResults(expected, actualSwift, 'node'))).toBe(false)
})

test('a mismatch names the case and both values', () => {
  const rows = compareResults({ add: '5' }, { add: '6' }, 'node')
  expect(rows).toEqual([{ name: 'add', status: 'mismatch', expected: '5', actual: '6' }])
  expect(passed(rows)).toBe(false)
})

test('a case the runtime did not report is missing', () => {
  const rows = compareResults({ add: '5' }, {}, 'node')
  expect(rows).toEqual([{ name: 'add', status: 'missing', expected: '5' }])
  expect(passed(rows)).toBe(false)
})

test('a case with no expected value for this runtime is unexpected', () => {
  const rows = compareResults({ overflow: expected.overflow }, { overflow: 1, extra: true }, 'android-arm64')
  expect(rows).toEqual([
    { name: 'overflow', status: 'unexpected', actual: 1 },
    { name: 'extra', status: 'unexpected', actual: true },
  ])
  expect(passed(rows)).toBe(false)
})

test('a runtime left out of byRuntime need not report the case', () => {
  const rows = compareResults({ overflow: expected.overflow, add: '5' }, { add: '5' }, 'android-arm64')
  expect(rows).toEqual([{ name: 'add', status: 'ok' }])
})

test('a runtime that reports nothing has not passed', () => {
  expect(passed(compareResults({ overflow: expected.overflow }, {}, 'android-arm64'))).toBe(false)
})
