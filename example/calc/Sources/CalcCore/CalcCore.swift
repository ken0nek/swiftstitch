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
    private var count: Int64 = 0

    public init() {}

    public func increment() -> Int64 {
        count += 1
        return count
    }
}
