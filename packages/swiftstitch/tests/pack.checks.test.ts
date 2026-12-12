import { test, expect } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkIntegers } from '../src/pack/checks'

const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/calc.BridgeJS.json'), 'utf8'))
const checksSource = (skeleton: unknown) => checkIntegers([skeleton]).source
const unchecked = (skeleton: unknown) => checkIntegers([skeleton]).unchecked

type Exports = Record<string, any>

// A class each time: the checks change its prototype.
const counterClass = () => class FakeCounter {
  count: number
  stride: number
  constructor(start: number, step = 1) {
    this.count = start
    this.stride = step
  }
  get step() {
    return this.stride
  }
  set step(value: number) {
    this.stride = value
  }
  increment(by: number) {
    return (this.count += by)
  }
  static make() {
    return new FakeCounter(0)
  }
}

async function checked(skeleton: unknown, exports: Exports, FakeCounter = counterClass()): Promise<Exports> {
  const path = join(mkdtempSync(join(tmpdir(), 'swiftstitch-checks-')), 'wasm-checks.mjs')
  writeFileSync(path, checksSource(skeleton)!)
  return (await import(path)).checkedExports({ JSCounter: FakeCounter, JSPoint: { init: (x: number, y: number) => ({ x, y }) }, ...exports })
}

const int32 = { integer: { _0: { isSigned: true, width: 'w32' } } }
const uint8 = { integer: { _0: { isSigned: false, width: 'w8' } } }

test('an Int argument outside 32 bits is an error before WebAssembly wraps it', async () => {
  const exports = await checked(fixture(), { addInt: (a: number, b: number) => a + b })
  expect(exports.addInt(2, 3)).toBe(5)
  expect(exports.addInt(-2147483648, 2147483647)).toBe(-1)
  expect(() => exports.addInt(4294967297, 0)).toThrow(RangeError)
  expect(() => exports.addInt(4294967297, 0)).toThrow('addInt: a is 4294967297, not an integer from -2147483648 to 2147483647')
  expect(() => exports.addInt(0, -2147483649)).toThrow('addInt: b is -2147483649')
})

test('a fraction and a string are not integers either', async () => {
  const exports = await checked(fixture(), { addInt: (a: number, b: number) => a + b })
  expect(() => exports.addInt(1.9, 0)).toThrow('addInt: a is 1.9, not an integer')
  expect(() => exports.addInt('7', 0)).toThrow(RangeError)
})

test('every integer in an array, at any depth, and the one in an optional are checked; nil is not', async () => {
  const exports = await checked(fixture(), {
    sum: (values: number[]) => values.length,
    rowSums: (rows: number[][]) => rows.length,
    successor: (value: number | null) => value,
  })
  expect(exports.sum([1, 2, 3])).toBe(3)
  expect(() => exports.sum([1, 2147483648])).toThrow('sum: values[] is 2147483648')
  expect(() => exports.rowSums([[1], [2, 4294967296]])).toThrow('rowSums: rows[][] is 4294967296')
  expect(exports.successor(null)).toBeNull()
  expect(exports.successor(41)).toBe(41)
  expect(() => exports.successor(4294967297)).toThrow('successor: value is 4294967297')
})

test('an argument left out is left for the glue, which applies the default; one that is given is checked', async () => {
  const exports = await checked(fixture(), { rounded: (x: number, places = 2) => [x, places] })
  expect(exports.rounded(3.14159)).toEqual([3.14159, 2])
  expect(exports.rounded(3.14159, 3)).toEqual([3.14159, 3])
  expect(() => exports.rounded(3.14159, 2.5)).toThrow('rounded: places is 2.5')
})

test('no default is repeated in the checks, so one of another type cannot be written wrongly', async () => {
  const skeleton = fixture()
  skeleton.exported.functions[0].parameters[0].defaultValue = { int: { _0: 5 } }
  skeleton.exported.functions[0].parameters[1].type = int32
  const source = checksSource(skeleton)!
  expect(source).toContain('"add": (a0, a1) => {')
  expect(source).not.toContain('= 5')
})

test('a function with no such integer is the function BridgeJS exported, untouched', async () => {
  const greet = (name: string) => name
  const add = (a: bigint, b: bigint) => a + b
  const exports = await checked(fixture(), { greet, add })
  expect(exports.greet).toBe(greet)
  expect(exports.add).toBe(add)
})

test('each integer type has the range of its Swift type', async () => {
  const skeleton = fixture()
  skeleton.exported.functions[1].parameters[0].type = uint8
  skeleton.exported.functions[1].parameters[1].type = { integer: { _0: { isSigned: false, width: 'word' } } }
  const exports = await checked(skeleton, { addInt: (a: number, b: number) => a + b })
  expect(exports.addInt(255, 4294967295)).toBe(4294967550)
  expect(() => exports.addInt(256, 0)).toThrow('not an integer from 0 to 255')
  expect(() => exports.addInt(0, -1)).toThrow('not an integer from 0 to 4294967295')
})

test('an integer field of a struct argument is checked', async () => {
  const skeleton = fixture()
  skeleton.exported.structs[0].properties[0].type = int32
  const exports = await checked(skeleton, { scale: (point: { x: number; y: number }) => point })
  expect(exports.scale({ x: 1, y: 2.5 }, 3)).toEqual({ x: 1, y: 2.5 })
  expect(() => exports.scale({ x: 2147483648, y: 0 }, 3)).toThrow('scale: point.x is 2147483648')
})

test('what a class constructor takes is checked, and an omitted argument is left for its default', async () => {
  const FakeCounter = counterClass()
  const exports = await checked(fixture(), {}, FakeCounter)
  const counter = new exports.JSCounter(40, 2)
  expect(counter.step).toBe(2)
  expect(counter instanceof FakeCounter).toBe(true)
  expect(new exports.JSCounter(40).step).toBe(1)
  expect(() => new exports.JSCounter(0, 4294967297)).toThrow('JSCounter: step is 4294967297')
  expect(exports.JSCounter.make().step).toBe(1)
})

test('a property setter is checked on every instance, whoever made it', async () => {
  const FakeCounter = counterClass()
  const exports = await checked(fixture(), {}, FakeCounter)
  const counter = new exports.JSCounter(0)
  counter.step = 5
  expect(counter.step).toBe(5)
  expect(() => {
    counter.step = 4294967297
  }).toThrow('JSCounter.step is 4294967297')
  expect(() => {
    FakeCounter.make().step = 0.5
  }).toThrow('JSCounter.step is 0.5')
})

test('a method of a class is checked on every instance, whoever made it', async () => {
  const skeleton = fixture()
  skeleton.exported.classes[0].methods[0].parameters = [{ label: 'by', name: 'amount', type: int32 }]
  const FakeCounter = counterClass()
  const exports = await checked(skeleton, {}, FakeCounter)
  const counter = new exports.JSCounter(40)
  expect(counter.increment(2)).toBe(42)
  expect(() => counter.increment(4294967296)).toThrow('JSCounter.increment: amount is 4294967296')
  expect(() => FakeCounter.make().increment(0.5)).toThrow('JSCounter.increment: amount is 0.5')
})

test('a facade with no such integer anywhere gets no checks file', () => {
  const skeleton = fixture()
  skeleton.exported.functions = skeleton.exported.functions.slice(0, 1)
  skeleton.exported.classes = []
  expect(checksSource(skeleton)).toBeUndefined()
})

const direction = { caseEnum: { _0: 'Direction' } }
const intEnum = { rawValueEnum: { _0: 'Level', _1: 'Int' } }
const stringEnum = { rawValueEnum: { _0: 'Theme', _1: 'String' } }
const effects = { isAsync: false, isThrows: false, isStatic: false }
const fn = (name: string, type: unknown, extra = {}) => ({ name, parameters: [{ label: '_', name: 'value', type }], returnType: { void: {} }, effects, ...extra })
const withFunctions = (...functions: unknown[]) => {
  const skeleton = fixture()
  skeleton.exported.functions.push(...functions)
  return skeleton
}

test('the examples have no form the checks cannot read', () => {
  expect(unchecked(fixture())).toEqual([])
  expect(unchecked(JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/planner.BridgeJS.json'), 'utf8')))).toEqual([])
})

test('a form the checks cannot read is named with its function, and every other function is still checked', async () => {
  const skeleton = withFunctions(
    fn('move', direction),
    fn('setLevel', intEnum),
    fn('tally', { dictionary: { _0: int32 } }),
    fn('ask', { closure: { _0: { parameters: [], returnType: int32, isAsync: false, isThrows: false }, useJSTypedClosure: false } }),
    fn('later', { quaternion: {} }),
  )
  skeleton.exported.functions[1].parameters[1].type = direction
  expect(unchecked(skeleton)).toEqual([
    'addInt: `b` is an enum',
    'move: `value` is an enum',
    'setLevel: `value` is an enum',
    'tally: `value` is a dictionary',
    'ask: `value` is a closure that returns an integer',
    'later: `value` is a type of kind `quaternion`',
  ])
  const exports = await checked(skeleton, { addInt: (a: number, b: number) => a + b, sum: (values: number[]) => values.length })
  expect(() => exports.addInt(4294967297, 0)).toThrow('addInt: a is 4294967297')
  expect(() => exports.sum([4294967297])).toThrow(RangeError)
})

test('a form that can hold no such integer is not named', () => {
  const closure = { closure: { _0: { parameters: [int32], returnType: { string: {} }, isAsync: false, isThrows: false }, useJSTypedClosure: false } }
  const harmless = [stringEnum, closure, { dictionary: { _0: { string: {} } } }, { jsObject: {} }, { jsValue: {} }]
  expect(unchecked(withFunctions(...harmless.map((type, i) => fn(`f${i}`, type))))).toEqual([])
})

test('a place in the exports the checks do not reach is named when an integer goes there, and only then', () => {
  const skeleton = withFunctions(fn('scaled', int32, { namespace: ['Math'] }), fn('shout', { string: {} }, { namespace: ['Text'] }))
  skeleton.exported.classes[0].methods.push(fn('make', int32, { effects: { ...effects, isStatic: true } }))
  skeleton.exported.classes.push({ name: 'Inner', namespace: ['Outer'], methods: [fn('set', int32)], properties: [] })
  skeleton.exported.structs[0].methods = [fn('times', int32)]
  skeleton.exported.enums = [{ name: 'Units', cases: [], staticMethods: [fn('convert', int32)], staticProperties: [] }]
  expect(unchecked(skeleton)).toEqual([
    'scaled: it is in a namespace',
    'JSCounter.make: it is static',
    'Inner.set: it is in a namespace',
    'JSPoint.times: it is a method of a struct',
    'Units.convert: it is static',
  ])
})

test('what BridgeJS adds later is named, not skipped in silence and not an error', () => {
  const skeleton = fixture()
  skeleton.exported.actors = [{ name: 'Worker' }]
  skeleton.exported.functions[0] = { name: 'broken' }
  expect(unchecked(skeleton)).toEqual(['broken: its parameters are in a form this version does not know', 'every export in `actors`'])
  expect(checksSource(skeleton)).toContain('addInt')
})

test('a struct that holds itself is named, not followed forever', () => {
  const skeleton = fixture()
  skeleton.exported.structs[0].properties.push({ name: 'next', isReadonly: false, isStatic: false, type: { array: { _0: { swiftStruct: { _0: 'JSPoint' } } } } })
  expect(unchecked(skeleton)).toContain('scale: `point.next[]` is a struct that holds itself')
})

test('what a struct initializer takes is checked', async () => {
  const skeleton = fixture()
  skeleton.exported.structs[0].constructor = { parameters: [{ label: 'x', name: 'x', type: int32 }], effects }
  const exports = await checked(skeleton, {})
  expect(exports.JSPoint.init(1, 2)).toEqual({ x: 1, y: undefined })
  expect(() => exports.JSPoint.init(4294967297)).toThrow('JSPoint.init: x is 4294967297')
})

test('a name JavaScript reserves or the checks use themselves does not break the file', async () => {
  const skeleton = fixture()
  skeleton.exported.functions[1].parameters[0].name = 'default'
  skeleton.exported.functions[1].parameters[1].name = 'exports'
  skeleton.exported.classes[0].jsName = 'integer'
  const exports = await checked(skeleton, { integer: counterClass(), addInt: (a: number, b: number) => a + b })
  expect(exports.addInt(2, 3)).toBe(5)
  expect(() => exports.addInt(4294967297, 0)).toThrow('addInt: default is 4294967297')
  expect(() => new exports.integer(0, 0.5)).toThrow('integer: step is 0.5')
})

test('the facades of one build are checked in one file', async () => {
  const other = { moduleName: 'More', exported: { functions: [fn('twice', int32)], classes: [], enums: [], structs: [], protocols: [], aliases: [] } }
  const { source, unchecked } = checkIntegers([fixture(), other])
  expect(unchecked).toEqual([])
  expect(source).toContain('from the BridgeJS skeletons of CalcJS, More')
  expect(source).toContain('addInt')
  expect(source).toContain('twice')
})
