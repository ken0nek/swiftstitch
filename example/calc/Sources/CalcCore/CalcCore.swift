public struct Point: Sendable, Equatable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public enum CalcError: Error, Sendable, Equatable {
    case negative(Double)
}

public func add(_ a: Int64, _ b: Int64) -> Int64 { a &+ b }

public func addInt(_ a: Int, _ b: Int) -> Int { a + b }

public func greet(_ name: String) -> String { "Hello, \(name)" }

public func sum(_ values: [Int]) -> Int { values.reduce(0, +) }

public func evens(_ values: [Int]) -> [Bool] { values.map { $0.isMultiple(of: 2) } }

public func rowSums(_ rows: [[Int]]) -> [Int] { rows.map { $0.reduce(0, +) } }

public func firstIndex(of value: Int, in values: [Int]) -> Int? { values.firstIndex(of: value) }

public func successor(of value: Int?) -> Int? { value.map { $0 + 1 } }

public func rounded(_ x: Double, places: Int = 2) -> Double {
    var scale = 1.0
    for _ in 0..<places { scale *= 10 }
    return (x * scale).rounded() / scale
}

public func scale(_ point: Point, by factor: Double) -> Point {
    Point(x: point.x * factor, y: point.y * factor)
}

public func double(_ n: Int64) async -> Int64 { n * 2 }

public func countUp(to limit: Int64, _ body: (Int64) -> Void) {
    for value in stride(from: 1, through: limit, by: 1) { body(value) }
}

public func squareRoot(_ x: Double) throws(CalcError) -> Double {
    if x < 0 { throw .negative(x) }
    return x.squareRoot()
}

public final class Counter {
    public private(set) var count: Int64
    public var step: Int

    public init(start: Int64, step: Int = 1) {
        count = start
        self.step = step
    }

    public func increment() -> Int64 {
        count += Int64(step)
        return count
    }
}

public func makeCounter(startingAt start: Int64) -> Counter? {
    start < 0 ? nil : Counter(start: start)
}

public func reading(of counter: Counter) -> Int64 { counter.count }
