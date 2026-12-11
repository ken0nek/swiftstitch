import CalcCore
import NitroModules

final class HybridCounter: HybridCounterSpec {
  private let counter = CalcCore.Counter()

  func increment() throws -> Int64 { counter.increment() }
}
