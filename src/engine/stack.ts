/**
 * LIFO stack over a plain array whose top is the last element. Histories
 * store stacks as arrays so that state stays plain data; all engine access
 * goes through these functions to keep the stack discipline explicit.
 */

export function stackPush<T>(stack: T[], item: T): void {
  stack.push(item)
}

export function stackPop<T>(stack: T[]): T | undefined {
  return stack.pop()
}

export function stackIsEmpty<T>(stack: readonly T[]): boolean {
  return stack.length === 0
}

/** Removes every item and returns them top-first (the order they would be popped). */
export function stackDrain<T>(stack: T[]): T[] {
  const drained: T[] = []
  while (stack.length > 0) drained.push(stack.pop() as T)
  return drained
}
