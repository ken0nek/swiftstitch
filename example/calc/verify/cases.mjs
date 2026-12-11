export async function run(api) {
  const out = {}
  out.add = api.add(2n, 3n)
  out.greet = api.greet('wörld 🌍')
  out.sum = api.sum([1, 2, 3])
  out.evens = api.evens([1, 2, 4])
  out.rowSums = api.rowSums([[1, 2], [3, 4], []])
  out.firstIndex = api.firstIndex(3, [5, 3, 1])
  out.firstIndexMissing = api.firstIndex(7, [5, 3, 1])
  out.successor = api.successor(41)
  out.successorOfNothing = api.successor(null)
  out.rounded = api.rounded(3.14159)
  out.roundedToThree = api.rounded(3.14159, 3)
  out.scale = api.scale({ x: 1, y: 2 }, 3)
  out.double = await api.double(21n)
  out.squareRoot = api.squareRoot(9)
  out.squareRootNegative = describeThrow(() => api.squareRoot(-1))
  let counted = ''
  api.countUp(3n, value => {
    counted += value
  })
  out.countUp = counted
  const counter = new api.JSCounter(0n)
  counter.increment()
  out.counter = counter.increment()
  counter.step = 5
  out.counterStep = counter.step
  counter.increment()
  out.counterCount = counter.count
  out.counterReading = api.reading(counter)
  counter.release()
  const started = new api.JSCounter(10n, 2)
  out.counterStarted = started.increment()
  out.counterStepPast32Bits = describeThrow(() => {
    started.step = 4294967297
    return started.step
  })
  started.release()
  out.counterStartedPast32Bits = describeThrow(() => new api.JSCounter(0n, 4294967297).step)
  const made = api.makeCounter(40n)
  out.madeCounter = made.increment()
  made.release()
  out.madeCounterFromNegative = api.makeCounter(-1n)
  out.addIntArgumentPast32Bits = describeThrow(() => api.addInt(4294967297, 0))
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
