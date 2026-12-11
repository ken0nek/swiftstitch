import { Apple, type HybridObject, type Int64 } from 'nitro-core'

export * from '#nitro/Counter'

@Apple({ language: 'swift', implementation: { className: 'HybridCounter' } })
export declare class Counter extends HybridObject {
  constructor()
  increment(): Int64
}
