import CalcCore
import Foundation

var out: [String: Any] = [:]
out["add"] = String(add(2, 3))
out["greet"] = greet("wörld 🌍")
out["sum"] = sum([1, 2, 3])
out["evens"] = evens([1, 2, 4])
out["rowSums"] = rowSums([[1, 2], [3, 4], []])
out["firstIndex"] = firstIndex(of: 3, in: [5, 3, 1]) ?? NSNull()
out["firstIndexMissing"] = firstIndex(of: 7, in: [5, 3, 1]) ?? NSNull()
out["successor"] = successor(of: 41) ?? NSNull()
out["successorOfNothing"] = successor(of: nil) ?? NSNull()
out["rounded"] = rounded(3.14159)
out["roundedToThree"] = rounded(3.14159, places: 3)
let scaled = scale(Point(x: 1, y: 2), by: 3)
out["scale"] = ["x": scaled.x, "y": scaled.y]
out["double"] = String(await double(21))
do throws(CalcError) {
    out["squareRoot"] = try squareRoot(9)
    out["squareRootNegative"] = try squareRoot(-1)
} catch {
    out["squareRootNegative"] = "CalcError: \(error)"
}
var counted = ""
countUp(to: 3) { counted += String($0) }
out["countUp"] = counted
let counter = Counter(start: 0)
_ = counter.increment()
out["counter"] = String(counter.increment())
counter.step = 5
out["counterStep"] = counter.step
_ = counter.increment()
out["counterCount"] = String(counter.count)
out["counterReading"] = String(reading(of: counter))
let started = Counter(start: 10, step: 2)
out["counterStarted"] = String(started.increment())
started.step = 4_294_967_297
out["counterStepPast32Bits"] = started.step
out["counterStartedPast32Bits"] = Counter(start: 0, step: 4_294_967_297).step
out["madeCounter"] = makeCounter(startingAt: 40).map { String($0.increment()) } ?? NSNull()
out["madeCounterFromNegative"] = makeCounter(startingAt: -1).map { String($0.count) } ?? NSNull()
out["addIntArgumentPast32Bits"] = addInt(4_294_967_297, 0)
out["addIntPast32Bits"] = addInt(2_147_483_647, 1)

let data = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
