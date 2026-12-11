import { Calc } from '#nitro/Calc'
import { Counter } from '#nitro/Counter'

class JSCounter {
  constructor() {
    this.counter = new Counter()
  }

  increment() {
    return this.counter.increment()
  }

  release() {
    this.counter.dispose()
  }
}

export async function init() {
  return {
    exports: {
      add: (a, b) => Calc.add(a, b),
      addInt: (a, b) => Calc.addInt(a, b),
      greet: name => Calc.greet(name),
      scale: (point, factor) => Calc.scale(point, factor),
      double: n => Calc.doubled(n),
      squareRoot: x => Calc.squareRoot(x),
      JSCounter,
    },
  }
}
