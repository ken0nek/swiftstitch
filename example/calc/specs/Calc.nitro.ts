import { Apple, type HybridObject, type Int64 } from 'nitro-core'

export * from '#nitro/Calc'

export interface Point {
  x: number
  y: number
}

@Apple({ language: 'swift', implementation: { className: 'HybridCalc' } })
export declare class Calc extends HybridObject {
  static add(a: Int64, b: Int64): Int64
  static addInt(a: number, b: number): number
  static greet(name: string): string
  static scale(point: Point, factor: number): Point
  // Not `double`: nitrogen writes the name into C++, where it is a keyword, and the module stops compiling.
  static doubled(n: Int64): Promise<Int64>
  static squareRoot(x: number): number
}
