import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSkeleton } from '../src/emit/skeleton'

const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/calc.BridgeJS.json'), 'utf8'))

test('reads the functions, the struct and the class of the example skeleton', () => {
  const skeleton = readSkeleton(fixture())
  expect(skeleton.moduleName).toBe('CalcJS')
  expect(skeleton.functions.map(fn => fn.name)).toEqual([
    'add',
    'addInt',
    'greet',
    'scale',
    'double',
    'squareRoot',
    'sum',
    'evens',
    'rowSums',
    'firstIndex',
    'successor',
    'rounded',
    'makeCounter',
    'reading',
    'countUp',
  ])
  expect(skeleton.structs).toEqual([
    { name: 'JSPoint', fields: [{ name: 'x', type: { kind: 'double' } }, { name: 'y', type: { kind: 'double' } }] },
  ])
  expect(
    skeleton.classes.map(cls => [cls.name, cls.initializer?.parameters.map(parameter => parameter.name), cls.methods.map(method => method.name)]),
  ).toEqual([['JSCounter', ['start', 'step'], ['increment']]])
  expect(skeleton.classes[0].properties).toEqual([
    { name: 'count', type: { kind: 'integer', swiftName: 'Int64' }, isReadonly: true },
    { name: 'step', type: { kind: 'integer', swiftName: 'Int' }, isReadonly: false },
  ])
  expect(skeleton.notRead).toEqual([])
})

test('reads labels, integer widths and effects', () => {
  const byName = Object.fromEntries(readSkeleton(fixture()).functions.map(fn => [fn.name, fn]))
  expect(byName.add.parameters[0]).toEqual({ label: undefined, name: 'a', type: { kind: 'integer', swiftName: 'Int64' } })
  expect(byName.addInt.returnType).toEqual({ kind: 'integer', swiftName: 'Int' })
  expect(byName.scale.parameters.map(parameter => parameter.label)).toEqual([undefined, 'by'])
  expect(byName.scale.returnType).toEqual({ kind: 'struct', name: 'JSPoint' })
  expect([byName.double.isAsync, byName.double.isThrows]).toEqual([true, false])
  expect([byName.squareRoot.isAsync, byName.squareRoot.isThrows]).toEqual([false, true])
})

test('a type discriminator BridgeJS 0.65.0 does not have is an error that names it', () => {
  const skeleton = fixture()
  skeleton.exported.functions[0].returnType = { int: { _0: { isSigned: true, width: 'w64' } } }
  expect(() => readSkeleton(skeleton)).toThrow(/function `add`.*unknown type `int`/s)
})

test('an integer width it does not know is an error that names it', () => {
  const skeleton = fixture()
  skeleton.exported.functions[0].returnType = { integer: { _0: { isSigned: true, width: 'w128' } } }
  expect(() => readSkeleton(skeleton)).toThrow(/unknown integer width `w128`/)
})

test('a key of `exported` it does not know is an error that names it', () => {
  const skeleton = fixture()
  skeleton.exported.actors = []
  expect(() => readSkeleton(skeleton)).toThrow(/unknown key `exported.actors`/)
})

test('a function without its effects is an error, not a function that neither throws nor awaits', () => {
  const skeleton = fixture()
  delete skeleton.exported.functions[5].effects.isThrows
  expect(() => readSkeleton(skeleton)).toThrow(/function `squareRoot`.*effects.isThrows/s)
})

test('a type BridgeJS has and the reader does not model is kept by name, for the emitter to refuse', () => {
  const skeleton = fixture()
  skeleton.exported.functions[2].returnType = { dictionary: { _0: { string: {} } } }
  expect(readSkeleton(skeleton).functions[2].returnType).toEqual({ kind: 'unsupported', discriminator: 'dictionary' })
})

test('reads an array and an optional around the type they hold, to any depth', () => {
  const byName = Object.fromEntries(readSkeleton(fixture()).functions.map(fn => [fn.name, fn]))
  const int = { kind: 'integer', swiftName: 'Int' } as const
  expect(byName.evens.returnType).toEqual({ kind: 'array', element: { kind: 'bool' } })
  expect(byName.rowSums.parameters[0].type).toEqual({ kind: 'array', element: { kind: 'array', element: int } })
  expect(byName.successor.returnType).toEqual({ kind: 'optional', wrapped: int, absence: 'null' })
})

test('an optional JavaScript sees as undefined is read as one', () => {
  const skeleton = fixture()
  skeleton.exported.functions[10].returnType.nullable._1 = 'undefined'
  expect(readSkeleton(skeleton).functions[10].returnType).toMatchObject({ kind: 'optional', absence: 'undefined' })
})

test('reads a default value as the literal JavaScript writes, and keeps another kind by name', () => {
  const skeleton = fixture()
  expect(readSkeleton(skeleton).functions[11].parameters[1].defaultValue).toEqual({ kind: 'literal', js: '2' })
  skeleton.exported.functions[2].parameters[0].defaultValue = { string: { _0: 'wörld "x"' } }
  skeleton.exported.functions[10].parameters[0].defaultValue = { null: {} }
  skeleton.exported.functions[11].parameters[1].defaultValue = { object: { _0: 'JSCounter' } }
  const functions = readSkeleton(skeleton).functions
  expect(functions[2].parameters[0].defaultValue).toEqual({ kind: 'literal', js: '"wörld \\"x\\""' })
  expect(functions[10].parameters[0].defaultValue).toEqual({ kind: 'literal', js: 'null' })
  expect(functions[11].parameters[1].defaultValue).toEqual({ kind: 'unsupported', discriminator: 'object' })
})

test('enums, protocols, aliases, namespaces and static members are listed as not read', () => {
  const skeleton = fixture()
  skeleton.exported.enums = [{ name: 'Direction' }]
  skeleton.exported.functions[0].namespace = ['Math']
  skeleton.exported.classes[0].methods[0].effects.isStatic = true
  skeleton.exported.classes[0].properties = [{ name: 'count', isReadonly: true, isStatic: true, type: { double: {} } }]
  expect(readSkeleton(skeleton).notRead).toEqual([
    'function `add`: a namespace',
    'class `JSCounter`: static property `count`',
    'class `JSCounter`: static method `increment`',
    'enum `Direction`',
  ])
})

test('reads an instance of an exported class as a type', () => {
  const byName = Object.fromEntries(readSkeleton(fixture()).functions.map(fn => [fn.name, fn]))
  expect(byName.reading.parameters[0].type).toEqual({ kind: 'class', name: 'JSCounter' })
  expect(byName.makeCounter.returnType).toEqual({ kind: 'optional', wrapped: { kind: 'class', name: 'JSCounter' }, absence: 'null' })
})

test('reads a closure with what it takes, what it returns and its effects', () => {
  const countUp = readSkeleton(fixture()).functions[14]
  expect(countUp.parameters[1].type).toEqual({
    kind: 'closure',
    parameters: [{ kind: 'integer', swiftName: 'Int64' }],
    returnType: { kind: 'void' },
    isAsync: false,
    isThrows: false,
  })
})
