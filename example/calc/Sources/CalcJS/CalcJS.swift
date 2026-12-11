import CalcCore
import JavaScriptKit

// BridgeJS rejects a type from another target in an exported signature
// ("Unsupported type"), so the facade declares its own copy of each boundary type.
@JS public struct JSPoint {
    public var x: Double
    public var y: Double

    @JS public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

@JS public func add(_ a: Int64, _ b: Int64) -> Int64 { CalcCore.add(a, b) }

@JS public func addInt(_ a: Int, _ b: Int) -> Int { CalcCore.addInt(a, b) }

@JS public func greet(_ name: String) -> String { CalcCore.greet(name) }

@JS public func scale(_ point: JSPoint, by factor: Double) -> JSPoint {
    let scaled = CalcCore.scale(Point(x: point.x, y: point.y), by: factor)
    return JSPoint(x: scaled.x, y: scaled.y)
}

@JS public func double(_ n: Int64) async -> Int64 { await CalcCore.double(n) }

// BridgeJS exports only `throws(JSException)`, and that type aborts off Wasm,
// so the core keeps its own typed error and the facade translates it here.
@JS public func squareRoot(_ x: Double) throws(JSException) -> Double {
    do throws(CalcError) {
        return try CalcCore.squareRoot(x)
    } catch {
        throw JSException(message: "negative input")
    }
}

@JS public func sum(_ values: [Int]) -> Int { CalcCore.sum(values) }

@JS public func evens(_ values: [Int]) -> [Bool] { CalcCore.evens(values) }

@JS public func rowSums(_ rows: [[Int]]) -> [Int] { CalcCore.rowSums(rows) }

@JS public func firstIndex(of value: Int, in values: [Int]) -> Int? { CalcCore.firstIndex(of: value, in: values) }

@JS public func successor(of value: Int?) -> Int? { CalcCore.successor(of: value) }

@JS public func rounded(_ x: Double, places: Int = 2) -> Double { CalcCore.rounded(x, places: places) }

@JS public func makeCounter(startingAt start: Int64) -> JSCounter? {
    CalcCore.makeCounter(startingAt: start).map(JSCounter.init)
}

@JS public func reading(of counter: JSCounter) -> Int64 { CalcCore.reading(of: counter.counter) }

@JS public func countUp(to limit: Int64, _ body: (Int64) -> Void) { CalcCore.countUp(to: limit, body) }

@JS public class JSCounter {
    let counter: Counter

    @JS public init(start: Int64, step: Int = 1) {
        counter = Counter(start: start, step: step)
    }

    init(_ counter: Counter) {
        self.counter = counter
    }

    @JS public var count: Int64 { counter.count }

    @JS public var step: Int {
        get { counter.step }
        set { counter.step = newValue }
    }

    @JS public func increment() -> Int64 { counter.increment() }
}
