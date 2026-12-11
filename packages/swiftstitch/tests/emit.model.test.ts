import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emitFiles } from '../src/emit'
import { cxxSafe, hybridObjectName } from '../src/emit/model'
import { parseConfig } from '../src/pack/config'

const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/calc.BridgeJS.json'), 'utf8'))
const config = (extra: Record<string, unknown> = { nitro: { target: 'CalcCore' } }) =>
  parseConfig({
    name: 'calc',
    version: '0.1.0',
    wasm: { product: 'CalcWasm' },
    swiftpm: { product: 'CalcCore' },
    emit: { facade: 'CalcJS', core: 'CalcCore', typePrefix: 'JS' },
    ...extra,
  })
const android = { android: { product: 'CalcCxx', abis: ['arm64-v8a'], minSdk: 28 } }
const nitroNames = { cxxNamespace: ['calc'], moduleName: 'NitroCalc' }
const emitted = (skeleton: unknown, extra?: Record<string, unknown>) =>
  Object.fromEntries(emitFiles(skeleton, config(extra), nitroNames).map(file => [file.path, file.contents]))

const int32 = { integer: { _0: { isSigned: true, width: 'w32' } } }
const uint64 = { integer: { _0: { isSigned: false, width: 'w64' } } }

test('the functions object is named after the package', () => {
  expect(hybridObjectName('calc')).toBe('Calc')
  expect(hybridObjectName('@scope/tide-table')).toBe('TideTable')
})

test('a C++ keyword gets the underscore the Swift compiler gives it in its C++ header', () => {
  expect(cxxSafe('double')).toBe('double_')
  expect(cxxSafe('doubled')).toBe('doubled')
})

test('JavaScript keeps the facade name of a function whose spec name was escaped', () => {
  const files = emitted(fixture())
  expect(files['specs/Calc.nitro.ts']).toContain('static double_(n: Int64): Promise<Int64>')
  expect(files['react-native.js']).toContain('double: (n) => Calc.double_(n),')
})

test('only the 64-bit integers are bigint in a spec; the others are number and are converted at the call', () => {
  const skeleton = fixture()
  const add = skeleton.exported.functions[0]
  add.parameters[0].type = int32
  add.parameters[1].type = uint64
  add.returnType = uint64
  const files = emitted(skeleton)
  expect(files['specs/Calc.nitro.ts']).toContain("import { Apple, type HybridObject, type Int64, type UInt64 } from 'nitro-core'")
  expect(files['specs/Calc.nitro.ts']).toContain('static add(a: number, b: UInt64): UInt64')
  expect(files['apple/HybridCalc.swift']).toContain('static func add(a: Double, b: UInt64) throws -> UInt64 {\n    return CalcCore.add(Int32(a), b)')
})

test('a type is the core type without the facade prefix, and one that has no prefix keeps its name', () => {
  const skeleton = fixture()
  skeleton.exported.structs[0].name = 'Vector'
  skeleton.exported.functions[3].parameters[0].type = { swiftStruct: { _0: 'Vector' } }
  skeleton.exported.functions[3].returnType = { swiftStruct: { _0: 'Vector' } }
  expect(emitted(skeleton)['apple/HybridCalc.swift']).toContain('CalcCore.scale(CalcCore.Vector(x: point.x, y: point.y), by: factor)')
})

test('a class spec imports the interface it uses from the spec that declares it', () => {
  const skeleton = fixture()
  skeleton.exported.classes[0].methods[0].returnType = { swiftStruct: { _0: 'JSPoint' } }
  const spec = emitted(skeleton)['specs/Counter.nitro.ts']
  expect(spec).toContain("import type { Point } from './Calc.nitro'")
  expect(spec).not.toContain('export interface Point')
})

test('a string crosses to C++ as std.string', () => {
  const skeleton = fixture()
  skeleton.exported.structs[0].properties[0].type = { string: {} }
  const facade = emitted(skeleton, android)['Sources/CalcCxx/CalcCxx.swift']
  expect(facade).toContain('public var x: std.string')
  expect(facade).toContain('CalcCore.Point(x: String(point.x), y: point.y)')
  expect(facade).toContain('return Point(x: std.string(result.x), y: result.y)')
})

test('without an async function or a closure the Android facade needs no C++ header', () => {
  const skeleton = fixture()
  skeleton.exported.functions[4].effects.isAsync = false
  skeleton.exported.functions.splice(14, 1)
  const files = emitted(skeleton, android)
  expect(Object.keys(files)).toEqual(['wasm-checks.js', 'Sources/CalcCxx/CalcCxx.swift'])
  expect(files['Sources/CalcCxx/CalcCxx.swift']).not.toContain('import CalcCxxSupport')
})

test('every export emit cannot write is refused in one error, each by name', () => {
  const skeleton = fixture()
  skeleton.exported.functions[2].returnType = { dictionary: { _0: { string: {} } } }
  skeleton.exported.functions[1].parameters[1].defaultValue = { object: { _0: 'JSCounter' } }
  skeleton.exported.enums = [{ name: 'Direction' }]
  let message = ''
  try {
    emitted(skeleton)
  } catch (error) {
    message = (error as Error).message
  }
  expect(message.split('\n')).toEqual([
    'swiftstitch emit does not write these exports of CalcJS yet:',
    '  enum `Direction`',
    '  function `addInt`: a default value of kind `object` for `b`',
    '  function `greet`: the return type: a type of kind `dictionary`',
  ])
})

test('a class JavaScript cannot construct is refused', () => {
  const skeleton = fixture()
  delete skeleton.exported.classes[0].constructor
  expect(() => emitted(skeleton)).toThrow(/class `JSCounter`: no `@JS init`/)
})

test('a class named like the functions object is refused', () => {
  const skeleton = fixture()
  skeleton.exported.classes[0].name = 'JSCalc'
  expect(() => emitted(skeleton)).toThrow(/class `Calc`: the free functions are emitted as a HybridObject of the same name/)
})

test('Android refuses what its stand-in forms cannot hold, by name', () => {
  const skeleton = fixture()
  skeleton.exported.functions[4].effects.isThrows = true
  skeleton.exported.functions[2].effects.isAsync = true
  skeleton.exported.functions[5].returnType = { void: {} }
  let message = ''
  try {
    emitted(skeleton, android)
  } catch (error) {
    message = (error as Error).message
  }
  expect(message.split('\n')).toEqual([
    'swiftstitch emit does not write these for Android yet:',
    '  function `greet`: an `async` result that is not a sized integer, a floating-point number or a Bool',
    '  function `double`: `async` and `throws` together',
    '  function `squareRoot`: `throws` with no result',
  ])
})

test('an array is an array on every side, converted element by element where the element is', () => {
  const files = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('static evens(values: number[]): boolean[]')
  expect(files['specs/Calc.nitro.ts']).toContain('static rowSums(rows: number[][]): number[]')
  expect(files['apple/HybridCalc.swift']).toContain(
    'static func rowSums(rows: [[Double]]) throws -> [Double] {\n    return CalcCore.rowSums(rows.map { $0.map { Int($0) } }).map { Double($0) }',
  )
  expect(files['apple/HybridCalc.swift']).toContain('static func evens(values: [Double]) throws -> [Bool] {\n    return CalcCore.evens(values.map { Int($0) })')
  expect(files['react-native.js']).toContain('rowSums: (rows) => Calc.rowSums(rows),')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('public func rowSums(_ rows: [[Int]]) -> [Int] {\n    return CalcCore.rowSums(rows)')
})

test('an optional is undefined in a Nitro spec, and the entry gives JavaScript the null the facade gives', () => {
  const files = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('static firstIndex(value: number, values: number[]): number | undefined')
  expect(files['specs/Calc.nitro.ts']).toContain('static successor(value: number | undefined): number | undefined')
  expect(files['apple/HybridCalc.swift']).toContain(
    'static func successor(value: Double?) throws -> Double? {\n    return CalcCore.successor(of: value.map { Int($0) }).map { Double($0) }',
  )
  expect(files['react-native.js']).toContain('firstIndex: (value, values) => Calc.firstIndex(value, values) ?? null,')
  expect(files['react-native.js']).toContain('successor: (value) => Calc.successor(value ?? undefined) ?? null,')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('public func successor(of value: Int?) -> Int? {\n    return CalcCore.successor(of: value)')
})

test('an optional the facade gives as undefined stays undefined in the entry', () => {
  const skeleton = fixture()
  skeleton.exported.functions[10].returnType.nullable._1 = 'undefined'
  skeleton.exported.functions[10].parameters[0].type.nullable._1 = 'undefined'
  expect(emitted(skeleton)['react-native.js']).toContain('successor: (value) => Calc.successor(value),')
})

test('an optional result of an async function is converted when the promise resolves', () => {
  const skeleton = fixture()
  skeleton.exported.functions[10].effects.isAsync = true
  const files = emitted(skeleton)
  expect(files['specs/Calc.nitro.ts']).toContain('static successor(value: number | undefined): Promise<number | undefined>')
  expect(files['react-native.js']).toContain('successor: (value) => Calc.successor(value ?? undefined).then(result => result ?? null),')
})

test('arrays and optionals of a struct and of a string are rebuilt or passed inside the container', () => {
  const skeleton = fixture()
  const point = { swiftStruct: { _0: 'JSPoint' } }
  skeleton.exported.functions[3].parameters[0].type = { array: { _0: point } }
  skeleton.exported.functions[3].returnType = { nullable: { _0: point, _1: 'null' } }
  skeleton.exported.functions[2].parameters[0].type = { array: { _0: { string: {} } } }
  skeleton.exported.functions[2].returnType = { nullable: { _0: { string: {} }, _1: 'null' } }
  const files = emitted(skeleton, { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('static scale(point: Point[], factor: number): Point | undefined')
  expect(files['apple/HybridCalc.swift']).toContain(
    'static func scale(point: [Point], factor: Double) throws -> Point? {\n    return CalcCore.scale(point.map { CalcCore.Point(x: $0.x, y: $0.y) }, by: factor).map { Point(x: $0.x, y: $0.y) }',
  )
  expect(files['apple/HybridCalc.swift']).toContain('static func greet(name: [String]) throws -> String? {\n    return CalcCore.greet(name)')
  const facade = files['Sources/CalcCxx/CalcCxx.swift']
  expect(facade).toContain('public func greet(_ name: [String]) -> String? {\n    return CalcCore.greet(name)')
  expect(facade).toContain(
    'public func scale(_ point: [Point], by factor: Double) -> Point? {\n    return CalcCore.scale(point.map { CalcCore.Point(x: $0.x, y: $0.y) }, by: factor).map { Point(x: $0.x, y: $0.y) }',
  )
})

test('an array of optionals is converted element by element in the entry', () => {
  const skeleton = fixture()
  skeleton.exported.functions[6].parameters[0].type = { array: { _0: { nullable: { _0: int32, _1: 'null' } } } }
  skeleton.exported.functions[6].returnType = { array: { _0: { nullable: { _0: int32, _1: 'null' } } } }
  const files = emitted(skeleton)
  expect(files['specs/Calc.nitro.ts']).toContain('static sum(values: (number | undefined)[]): (number | undefined)[]')
  expect(files['react-native.js']).toContain('sum: (values) => Calc.sum(values.map(item => item ?? undefined)).map(item => item ?? null),')
})

test('a default value is applied by the JavaScript entry; the spec, the Swift class and the C++ caller take the argument', () => {
  const files = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('static rounded(x: number, places: number): number')
  expect(files['apple/HybridCalc.swift']).toContain('static func rounded(x: Double, places: Double) throws -> Double {\n    return CalcCore.rounded(x, places: Int(places))')
  expect(files['react-native.js']).toContain('rounded: (x, places = 2) => Calc.rounded(x, places),')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('public func rounded(_ x: Double, places: Int) -> Double {')
})

test('a default for a 64-bit integer is written as the bigint JavaScript passes for it', () => {
  const skeleton = fixture()
  skeleton.exported.functions[0].parameters[1].defaultValue = { int: { _0: 5 } }
  expect(emitted(skeleton)['react-native.js']).toContain('add: (a, b = 5n) => Calc.add(a, b),')
})

test('a class takes its initializer parameters and has its properties on every Nitro file', () => {
  const files = emitted(fixture())
  const spec = files['specs/Counter.nitro.ts']
  expect(spec).toContain('  constructor(start: Int64, step: number)\n  readonly count: Int64\n  step: number\n  increment(): Int64')
  const swift = files['apple/HybridCounter.swift']
  expect(swift).toContain('  let core: CalcCore.Counter\n')
  expect(swift).toContain('  init(start: Int64, step: Double) throws {\n    core = CalcCore.Counter(start: start, step: Int(step))\n    try super.init()\n  }')
  expect(swift).toContain('  var count: Int64 {\n    return core.count\n  }')
  expect(swift).toContain('  var step: Double {\n    get { return Double(core.step) }\n    set { core.step = Int(newValue) }\n  }')
  const entry = files['react-native.js']
  expect(entry).toContain('  constructor(start, step = 1) {\n    this.native = new Counter(start, step)\n  }')
  expect(entry).toContain('  get count() {\n    return this.native.count\n  }')
  expect(entry).toContain('  set step(value) {\n    this.native.step = value\n  }')
})

test('a class with no initializer parameters overrides the initializer its base has', () => {
  const skeleton = fixture()
  skeleton.exported.classes[0].constructor.parameters = []
  expect(emitted(skeleton)['apple/HybridCounter.swift']).toContain('  override init() throws {\n    core = CalcCore.Counter()\n    try super.init()\n  }')
})

test('an instance of a class crosses as the Hybrid object that holds the core instance', () => {
  const files = emitted(fixture())
  expect(files['specs/Calc.nitro.ts']).toContain("import type { Counter } from './Counter.nitro'")
  expect(files['specs/Calc.nitro.ts']).toContain('static makeCounter(start: Int64): Counter | undefined')
  expect(files['specs/Calc.nitro.ts']).toContain('static reading(counter: Counter): Int64')
  expect(files['apple/HybridCounter.swift']).toContain('  init(core: CalcCore.Counter) throws {\n    self.core = core\n    try super.init()\n  }')
  expect(files['apple/HybridCalc.swift']).toContain(
    'static func makeCounter(start: Int64) throws -> (any HybridCounterSpec)? {\n    return try CalcCore.makeCounter(startingAt: start).map { try HybridCounter(core: $0) }',
  )
  expect(files['apple/HybridCalc.swift']).toContain(
    'static func reading(counter: (any HybridCounterSpec)) throws -> Int64 {\n    return CalcCore.reading(of: (counter as! HybridCounter).core)',
  )
  const entry = files['react-native.js']
  expect(entry).toContain('  static wrap(native) {\n    const wrapped = Object.create(JSCounter.prototype)\n    wrapped.native = native\n    return wrapped\n  }')
  expect(entry).toContain('makeCounter: (start) => (result => (result == null ? null : JSCounter.wrap(result)))(Calc.makeCounter(start)),')
  expect(entry).toContain('reading: (counter) => Calc.reading(counter.native),')
})

test('a class that is not exported by the facade is refused as a type', () => {
  const skeleton = fixture()
  skeleton.exported.functions[13].parameters[0].type = { swiftHeapObject: { _0: 'JSLedger' } }
  expect(() => emitted(skeleton)).toThrow(/function `reading`: parameter `counter`: class `JSLedger`, which this target does not export/)
})

test('on Android a class is a Swift class that holds the core instance, and a function takes or returns one', () => {
  const files = emitFiles(fixture(), config(android))
  const facade = files.find(file => file.path === 'Sources/CalcCxx/CalcCxx.swift')!
  expect(facade.contents).toContain(
    [
      'public final class Counter {',
      '    let core: CalcCore.Counter',
      '',
      '    public init(start: Int64, step: Int) {',
      '        core = CalcCore.Counter(start: start, step: step)',
      '    }',
      '',
      '    init(core: CalcCore.Counter) {',
      '        self.core = core',
      '    }',
      '',
      '    public var count: Int64 {',
      '        return core.count',
      '    }',
      '',
      '    public var step: Int {',
      '        get { return core.step }',
      '        set { core.step = newValue }',
      '    }',
      '',
      '    public func increment() -> Int64 {',
      '        return core.increment()',
      '    }',
      '}',
    ].join('\n'),
  )
  expect(facade.contents).toContain(
    'public func makeCounter(startingAt start: Int64) -> Counter? {\n    return CalcCore.makeCounter(startingAt: start).map { Counter(core: $0) }\n}',
  )
  expect(facade.contents).toContain('public func reading(of counter: Counter) -> Int64 {\n    return CalcCore.reading(of: counter.core)\n}')
  expect(facade.contents).not.toContain('Not emitted')
  expect(files.flatMap(file => file.notes ?? [])).toEqual([])
})

test("on Android a class's method takes the stand-in forms a function does, under the class's name", () => {
  const skeleton = fixture()
  const increment = skeleton.exported.classes[0].methods[0]
  increment.effects.isThrows = true
  const thrown = emitFiles(skeleton, config(android)).find(file => file.path === 'Sources/CalcCxx/CalcCxx.swift')!.contents
  expect(thrown).toContain('public struct CounterIncrementResult {')
  expect(thrown).toContain(
    [
      '    public func increment() -> CounterIncrementResult {',
      '        do {',
      '            return CounterIncrementResult(value: try core.increment(), failure: nil)',
      '        } catch {',
      '            return CounterIncrementResult(value: nil, failure: String(describing: error))',
      '        }',
      '    }',
    ].join('\n'),
  )
  increment.effects.isThrows = false
  increment.effects.isAsync = true
  const awaited = emitFiles(skeleton, config(android)).find(file => file.path === 'Sources/CalcCxx/CalcCxx.swift')!.contents
  expect(awaited).toContain(
    [
      '    public func increment(_ completion: Int64Callback) {',
      '        let completion = Int64Completion(call: completion)',
      '        Task { [core] in',
      '            completion.call(numericCast(await core.increment()))',
      '        }',
      '    }',
    ].join('\n'),
  )
})

test('a closure parameter is a callback on each side, called before the function returns', () => {
  const files = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('static countUp(limit: Int64, body: (arg0: Int64) => void): void')
  expect(files['apple/HybridCalc.swift']).toContain(
    [
      '  static func countUp(limit: Int64, body: any Callback<(Int64), Void>) throws -> Void {',
      '    var failure: (any Error)?',
      '    CalcCore.countUp(to: limit, { arg0 in if failure == nil { do { try body.callSync(arg0) } catch { failure = error } } })',
      '    if let failure { throw failure }',
      '  }',
    ].join('\n'),
  )
  expect(files['react-native.js']).toContain('countUp: (limit, body) => Calc.countUp(limit, body),')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain(
    'public func countUp(to limit: Int64, _ body: Int64Callback) {\n    CalcCore.countUp(to: limit, { arg0 in body(numericCast(arg0)) })\n}',
  )
  const header = files['Sources/CalcCxxSupport/include/CalcCxxSupport.h']
  expect(header.match(/using Int64Callback = std::function<void\(int64_t\)>;/g)).toHaveLength(1)
})

test('a closure takes any number of values, each converted as an argument is', () => {
  const skeleton = fixture()
  skeleton.exported.functions[14].parameters[1].type.closure._0.parameters = [int32, { double: {} }]
  skeleton.exported.functions[14].effects.isThrows = true
  skeleton.exported.functions[14].returnType = { double: {} }
  const files = emitted(skeleton, { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('body: (arg0: number, arg1: number) => void): number')
  expect(files['apple/HybridCalc.swift']).toContain(
    [
      '  static func countUp(limit: Int64, body: any Callback<(Double, Double), Void>) throws -> Double {',
      '    var failure: (any Error)?',
      '    let result = try CalcCore.countUp(to: limit, { arg0, arg1 in if failure == nil { do { try body.callSync(Double(arg0), arg1) } catch { failure = error } } })',
      '    if let failure { throw failure }',
      '    return result',
      '  }',
    ].join('\n'),
  )
  expect(files['Sources/CalcCxxSupport/include/CalcCxxSupport.h']).toContain('using Int32DoubleCallback = std::function<void(int32_t, double)>;')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('{ arg0, arg1 in body(numericCast(arg0), arg1) }')
})

test('a closure of another shape is refused by name', () => {
  const closure = () => fixture().exported.functions[14].parameters[1].type
  const refusal = (edit: (skeleton: any) => void) => {
    const skeleton = fixture()
    edit(skeleton)
    try {
      emitted(skeleton)
    } catch (error) {
      return (error as Error).message
    }
    return ''
  }
  expect(refusal(s => (s.exported.functions[14].parameters[1].type.closure._0.returnType = { bool: {} }))).toContain(
    'function `countUp`: parameter `body`: a closure that returns a value',
  )
  expect(refusal(s => (s.exported.functions[14].parameters[1].type.closure._0.isThrows = true))).toContain('a closure that throws')
  expect(refusal(s => (s.exported.functions[14].parameters[1].type.closure._0.isAsync = true))).toContain('an `async` closure')
  expect(refusal(s => (s.exported.functions[14].returnType = closure()))).toContain('function `countUp`: the return type: a closure anywhere but as a parameter')
  expect(refusal(s => (s.exported.functions[14].parameters[1].type = { array: { _0: closure() } }))).toContain('a closure anywhere but as a parameter')
  expect(refusal(s => (s.exported.functions[14].effects.isAsync = true))).toContain('function `countUp`: a closure parameter of an `async` function')
})

test('on Android a closure takes a string as a std::string', () => {
  const skeleton = fixture()
  skeleton.exported.functions[14].parameters[1].type.closure._0.parameters = [{ string: {} }]
  const files = emitted(skeleton, android)
  expect(files['Sources/CalcCxxSupport/include/CalcCxxSupport.h']).toContain('#include <string>')
  expect(files['Sources/CalcCxxSupport/include/CalcCxxSupport.h']).toContain('using StringCallback = std::function<void(std::string)>;')
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('CalcCore.countUp(to: limit, { arg0 in body(std.string(arg0)) })')
})

test('Android leaves out a function whose closure takes a value C++ has no type for here', () => {
  const skeleton = fixture()
  skeleton.exported.functions[14].parameters[1].type.closure._0.parameters = [{ swiftStruct: { _0: 'JSPoint' } }]
  const files = emitFiles(skeleton, config(android))
  const facade = files.find(file => file.path === 'Sources/CalcCxx/CalcCxx.swift')!
  expect(facade.contents).toContain('// Not emitted: function countUp: its closure takes a value C++ has no callback type for here.')
  expect(facade.contents).not.toContain('func countUp')
})

test('a closure that takes nothing is written with no parameter list', () => {
  const skeleton = fixture()
  skeleton.exported.functions[14].parameters[1].type.closure._0.parameters = []
  const files = emitted(skeleton, { nitro: { target: 'CalcCore' }, ...android })
  expect(files['specs/Calc.nitro.ts']).toContain('body: () => void): void')
  expect(files['apple/HybridCalc.swift']).toContain(
    'CalcCore.countUp(to: limit, { if failure == nil { do { try body.callSync() } catch { failure = error } } })',
  )
  expect(files['Sources/CalcCxx/CalcCxx.swift']).toContain('CalcCore.countUp(to: limit, { body() })')
  expect(files['Sources/CalcCxxSupport/include/CalcCxxSupport.h']).toContain('using VoidCallback = std::function<void()>;')
})

test("the Android module's structs are Sendable, so an async function can hand one to its Task", () => {
  const skeleton = fixture()
  skeleton.exported.functions[4].parameters.push({ label: 'at', name: 'point', type: { swiftStruct: { _0: 'JSPoint' } } })
  const facade = emitted(skeleton, android)['Sources/CalcCxx/CalcCxx.swift']
  expect(facade).toContain('public struct Point: Sendable {')
  expect(facade).toContain('public func double(_ n: Int64, at point: Point, _ completion: Int64Callback) {')
})

test("an async method of a class hands the Task the core's instance, not the Hybrid object", () => {
  const skeleton = fixture()
  skeleton.exported.classes[0].methods[0].effects.isAsync = true
  expect(emitted(skeleton)['apple/HybridCounter.swift']).toContain(
    ['  func increment() throws -> any Promise<Int64> {', '    return .async { [core] in', '      return await core.increment()', '    }', '  }'].join('\n'),
  )
})

test('a spec names the C++ class Nitro calls on Android when the package has an Android target', () => {
  const both = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  expect(both['specs/Counter.nitro.ts']).toContain("import { Android, Apple, type HybridObject, type Int64 } from 'nitro-core'")
  expect(both['specs/Counter.nitro.ts']).toContain(
    [
      "@Apple({ language: 'swift', implementation: { className: 'HybridCounter' } })",
      `@Android({ language: 'c++', implementation: { className: 'HybridCounter', include: '"HybridCounter.hpp"' } })`,
      'export declare class Counter extends HybridObject {',
    ].join('\n'),
  )
  const appleOnly = emitted(fixture())
  expect(appleOnly['specs/Counter.nitro.ts']).not.toContain('Android')
})

test('the C++ class Nitro calls on Android forwards each member to the Swift module in its stand-in form', () => {
  const files = emitted(fixture(), { nitro: { target: 'CalcCore' }, ...android })
  const header = files['android/HybridCalc.hpp']
  expect(header).toContain('#include <NitroCalc/HybridCalcSpec.hpp>')
  expect(header).toContain('namespace margelo::nitro::calc {')
  expect(header).toContain('  static Promise<int64_t> double_(int64_t n);')
  expect(header).toContain('  static std::optional<HybridCounterSpecCxx> makeCounter(int64_t start);')
  expect(header).toContain('  static void countUp(int64_t limit, const Callback<void(int64_t)>& body);')
  const source = files['android/HybridCalc.cpp']
  expect(source).toContain('  return static_cast<double>(CalcCxx::addInt(static_cast<swift::Int>(a), static_cast<swift::Int>(b)));')
  expect(source).toContain(
    [
      'Promise<int64_t> HybridCalc::double_(int64_t n) {',
      '  auto promise = Promise<int64_t>::pending();',
      '  CalcCxx::double_(n, [promise](int64_t value) { promise.resolve(int64_t(value)); });',
      '  return promise;',
      '}',
    ].join('\n'),
  )
  expect(source).toContain(
    [
      '  CalcCxx::SquareRootResult result = CalcCxx::squareRoot(x);',
      '  if (result.isFailure()) throw std::runtime_error(std::string(result.getFailure()));',
      '  return result.getValue();',
    ].join('\n'),
  )
  expect(source).toContain('  return CalcCxx::reading(std::dynamic_pointer_cast<HybridCounter>(counter.getNativeObject())->core);')
  expect(source).toContain('HybridCounterSpecCxx::fromNative(std::make_shared<HybridCounter>(item))')
  expect(source).toContain(
    [
      '  std::exception_ptr failure;',
      '  CalcCxx::countUp(limit, [&](int64_t arg0) {',
      '    if (failure) return;',
      '    try {',
      '      body.callSync(arg0);',
      '    } catch (...) {',
      '      failure = std::current_exception();',
      '    }',
      '  });',
      '  if (failure) std::rethrow_exception(failure);',
    ].join('\n'),
  )
  const counter = files['android/HybridCounter.hpp']
  expect(counter).toContain('  HybridCounter(int64_t start, double step);\n  explicit HybridCounter(const CalcCxx::Counter& core);')
  expect(counter).toContain('  double getStep() override;\n  void setStep(double step) override;')
  expect(counter).toContain('  CalcCxx::Counter core;')
  expect(files['android/HybridCounter.cpp']).toContain(
    'HybridCounter::HybridCounter(int64_t start, double step) : core(CalcCxx::Counter::init(start, static_cast<swift::Int>(step))) {}',
  )
})

test('a member the Swift module leaves out on Android is still in the C++ class, and throws', () => {
  const skeleton = fixture()
  skeleton.exported.functions[14].parameters[1].type.closure._0.parameters = [{ swiftStruct: { _0: 'JSPoint' } }]
  const source = emitted(skeleton, { nitro: { target: 'CalcCore' }, ...android })['android/HybridCalc.cpp']
  expect(source).toContain(
    'throw std::runtime_error("countUp is not available on Android: its closure takes a value C++ has no callback type for here.");',
  )
})

test('the C++ classes are written only for a package that has both the Nitro and the Android target', () => {
  expect(Object.keys(emitted(fixture())).some(path => path.startsWith('android/'))).toBe(false)
  expect(Object.keys(emitted(fixture(), android)).some(path => path.startsWith('android/'))).toBe(false)
  expect(() => emitFiles(fixture(), config({ nitro: { target: 'CalcCore' }, ...android }))).toThrow(/nitro\.json/)
})

test("a property's accessor in C++ is the one the Swift compiler writes: a Bool that starts with `is` keeps its name", () => {
  const skeleton = fixture()
  const properties = skeleton.exported.classes[0].properties
  properties.push(
    { name: 'isOpen', type: { bool: {} }, isReadonly: false, isStatic: false },
    { name: 'issue', type: { bool: {} }, isReadonly: true, isStatic: false },
    { name: 'isCount', type: { integer: { _0: { isSigned: true, width: 'word' } } }, isReadonly: true, isStatic: false },
  )
  const source = emitted(skeleton, { nitro: { target: 'CalcCore' }, ...android })['android/HybridCounter.cpp']
  expect(source).toContain('bool HybridCounter::getIsOpen() {\n  return core.isOpen();\n}')
  expect(source).toContain('void HybridCounter::setIsOpen(bool isOpen) {\n  core.setIsOpen(isOpen);\n}')
  expect(source).toContain('bool HybridCounter::getIssue() {\n  return core.issue();\n}')
  expect(source).toContain('double HybridCounter::getIsCount() {\n  return static_cast<double>(core.getIsCount());\n}')
})
