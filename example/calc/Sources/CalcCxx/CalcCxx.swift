import CalcCore
import CalcCxxSupport
import CxxStdlib

// The header the Swift compiler writes for C++ leaves out a function that is
// `async`, that throws, or that takes a closure, and a type from another
// module. Each declaration below is the form it does accept.

public func add(_ a: Int64, _ b: Int64) -> Int64 { CalcCore.add(a, b) }

public func greet(_ name: std.string) -> std.string { std.string(CalcCore.greet(String(name))) }

public struct Point {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public func scale(_ point: Point, by factor: Double) -> Point {
    let scaled = CalcCore.scale(CalcCore.Point(x: point.x, y: point.y), by: factor)
    return Point(x: scaled.x, y: scaled.y)
}

public enum SquareRootResult {
    case value(Double)
    case negative(Double)
}

public func squareRoot(_ x: Double) -> SquareRootResult {
    do throws(CalcError) {
        return .value(try CalcCore.squareRoot(x))
    } catch {
        switch error {
        case .negative(let input): return .negative(input)
        }
    }
}

// `int64_t` is `long long` on Apple platforms and `long` on Android, so Swift sees the
// callback's parameter as `Int64` on one and `Int` on the other. `numericCast` fits both.
public func countUp(to limit: Int64, _ body: Int64Callback) {
    CalcCore.countUp(to: limit) { body(numericCast($0)) }
}

private struct Completion: @unchecked Sendable {
    let call: Int64Callback
}

public func doubled(_ n: Int64, _ completion: Int64Callback) {
    let completion = Completion(call: completion)
    Task { completion.call(numericCast(await CalcCore.double(n))) }
}
