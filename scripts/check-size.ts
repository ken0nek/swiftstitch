import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Not less: two builds of the same sources differ by up to 0.24%, and the exports that tripled the test cases of
// example/calc added 0.71%. One `JSONEncoder` from FoundationEssentials adds 85%.
const ALLOWED_GROWTH = 0.01

type Sizes = Record<string, Record<'linked' | 'wasm-opt', number>>
interface PackedSizes {
  targets: { wasm: { wasmOpt: string | null; brotli?: { bytes: number } } }
}

const SIZES_FILE = 'scripts/module-sizes.json'
const number = (value: number) => value.toLocaleString('en-US')

export function checkSize(name: string, record: PackedSizes, sizes: Sizes): { ok: boolean; line: string } {
  const { brotli, wasmOpt } = record.targets.wasm
  if (!brotli) throw new Error(`the tarball of ${name} has no Brotli size. Pack it with --brotli`)
  const kind = wasmOpt ? 'wasm-opt' : 'linked'
  const recorded = sizes[name]?.[kind]
  if (!recorded) throw new Error(`${SIZES_FILE} has no \`${kind}\` size for ${name}`)
  const ok = brotli.bytes <= recorded * (1 + ALLOWED_GROWTH)
  const change = `${(((brotli.bytes - recorded) / recorded) * 100).toFixed(2)}%`
  const line = `module size: ${name}, ${kind}: ${number(brotli.bytes)} bytes with Brotli, recorded ${number(recorded)} (${change})`
  return { ok, line: ok ? line : `${line}. More than ${ALLOWED_GROWTH * 100}% larger: find what grew, or write the new size to ${SIZES_FILE} and say why in the commit` }
}

if (import.meta.main) {
  const [name, tarball] = process.argv.slice(2)
  const record = JSON.parse(execFileSync('tar', ['-xzOf', tarball, 'package/swiftstitch-pack.json'], { encoding: 'utf8' }))
  const sizes = JSON.parse(readFileSync(join(import.meta.dirname, 'module-sizes.json'), 'utf8'))
  const { ok, line } = checkSize(name, record, sizes)
  console.log(line)
  if (!ok) process.exit(1)
}
