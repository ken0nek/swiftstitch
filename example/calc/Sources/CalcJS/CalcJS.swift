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

@JS public class JSCounter {
    private let counter = Counter()

    @JS public init() {}

    @JS public func increment() -> Int64 { counter.increment() }
}
