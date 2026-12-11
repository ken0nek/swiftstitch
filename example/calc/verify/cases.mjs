export async function run(api) {
  const out = {}
  out.add = api.add(2n, 3n)
  out.greet = api.greet('wörld 🌍')
  out.scale = api.scale({ x: 1, y: 2 }, 3)
  out.double = await api.double(21n)
  out.squareRoot = api.squareRoot(9)
  out.squareRootNegative = describeThrow(() => api.squareRoot(-1))
  const counter = new api.JSCounter()
  counter.increment()
  out.counter = counter.increment()
  counter.release()
  // Last on purpose: a Wasm trap leaves the instance unusable.
  out.addIntPast32Bits = describeThrow(() => api.addInt(2147483647, 1))
  return out
}

function describeThrow(call) {
  try {
    return call()
  } catch (error) {
    return `${error.constructor.name}: ${error.message}`
  }
}
