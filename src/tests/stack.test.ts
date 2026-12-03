import { describe, expect, it } from 'vitest'
import { stackDrain, stackIsEmpty, stackPop, stackPush } from '../engine/stack'

describe('stack', () => {
  it('pops in LIFO order', () => {
    const stack: number[] = []
    stackPush(stack, 1)
    stackPush(stack, 2)
    expect(stackPop(stack)).toBe(2)
    expect(stackPop(stack)).toBe(1)
    expect(stackPop(stack)).toBeUndefined()
    expect(stackIsEmpty(stack)).toBe(true)
  })

  it('drains every item top-first, including undefined items', () => {
    const stack: (number | undefined)[] = [1, undefined, 2]
    expect(stackDrain(stack)).toEqual([2, undefined, 1])
    expect(stack).toEqual([])
  })
})
