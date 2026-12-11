import { isDeepStrictEqual } from 'node:util'

export type Runtime = 'node' | 'browser' | 'swiftpm' | `android-${string}` | 'react-native-ios' | 'react-native-android'

/**
 * One case's expected value: a JSON value every runtime must report, or
 * `{ "byRuntime": { "<runtime>": value } }` for a known per-runtime difference.
 * A runtime absent from `byRuntime` must not report the case.
 */
export type ExpectedTable = Record<string, unknown>

export type CaseResult =
  | { name: string; status: 'ok' }
  | { name: string; status: 'mismatch'; expected: unknown; actual: unknown }
  | { name: string; status: 'missing'; expected: unknown }
  | { name: string; status: 'unexpected'; actual: unknown }

const NOT_EXPECTED = Symbol('not expected on this runtime')

export function compareResults(
  expected: ExpectedTable,
  actual: Record<string, unknown>,
  runtime: Runtime,
): CaseResult[] {
  const rows: CaseResult[] = []
  for (const [name, entry] of Object.entries(expected)) {
    const want = expectedFor(entry, runtime)
    const reported = name in actual
    if (want === NOT_EXPECTED) {
      if (reported) rows.push({ name, status: 'unexpected', actual: actual[name] })
    } else if (!reported) {
      rows.push({ name, status: 'missing', expected: want })
    } else if (isDeepStrictEqual(want, actual[name])) {
      rows.push({ name, status: 'ok' })
    } else {
      rows.push({ name, status: 'mismatch', expected: want, actual: actual[name] })
    }
  }
  for (const name of Object.keys(actual)) {
    if (!(name in expected)) rows.push({ name, status: 'unexpected', actual: actual[name] })
  }
  return rows
}

export function passed(rows: readonly CaseResult[]): boolean {
  return rows.length > 0 && rows.every(row => row.status === 'ok')
}

function expectedFor(entry: unknown, runtime: Runtime): unknown {
  if (typeof entry === 'object' && entry !== null && 'byRuntime' in entry) {
    const byRuntime = (entry as { byRuntime: Record<string, unknown> }).byRuntime
    return runtime in byRuntime ? byRuntime[runtime] : NOT_EXPECTED
  }
  return entry
}
