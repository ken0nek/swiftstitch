import CalcCore
import NitroModules

final class HybridCalc: HybridCalcSpec {
  static func add(a: Int64, b: Int64) throws -> Int64 { CalcCore.add(a, b) }

  static func addInt(a: Double, b: Double) throws -> Double { Double(CalcCore.addInt(Int(a), Int(b))) }

  static func greet(name: String) throws -> String { CalcCore.greet(name) }

  static func scale(point: Point, factor: Double) throws -> Point {
    let scaled = CalcCore.scale(CalcCore.Point(x: point.x, y: point.y), by: factor)
    return Point(x: scaled.x, y: scaled.y)
  }

  static func doubled(n: Int64) throws -> any Promise<Int64> {
    .async { await CalcCore.double(n) }
  }

  static func squareRoot(x: Double) throws -> Double { try CalcCore.squareRoot(x) }
}
