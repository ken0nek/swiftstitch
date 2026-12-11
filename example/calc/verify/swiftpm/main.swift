import CalcCore
import Foundation

var out: [String: Any] = [:]
out["add"] = String(add(2, 3))
out["greet"] = greet("wörld 🌍")
let scaled = scale(Point(x: 1, y: 2), by: 3)
out["scale"] = ["x": scaled.x, "y": scaled.y]
out["double"] = String(await double(21))
do throws(CalcError) {
    out["squareRoot"] = try squareRoot(9)
    out["squareRootNegative"] = try squareRoot(-1)
} catch {
    out["squareRootNegative"] = "CalcError: \(error)"
}
let counter = Counter()
_ = counter.increment()
out["counter"] = String(counter.increment())
out["addIntPast32Bits"] = addInt(2_147_483_647, 1)

let data = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
