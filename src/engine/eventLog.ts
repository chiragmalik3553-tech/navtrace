/**
 * Append-only, ordered audit log. Sequence numbers are assigned here, in
 * append order, starting at 1 with no gaps. Logged events are frozen.
 */
import type { NavigationEvent } from '../types/events'
import { deepFreeze } from '../utils/helpers'

export type EventDraft = Omit<NavigationEvent, 'seq'>

const MAX_COPY_DEPTH = 16

function copyValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (depth >= MAX_COPY_DEPTH) return null
  if (Array.isArray(value)) return Array.from(value, (item) => copyValue(item, depth + 1))
  if (typeof value === 'object') {
    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return null
    const copy: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      // defineProperty, not assignment: an own "__proto__" key must stay
      // data and must not replace the copy's prototype.
      Object.defineProperty(copy, key, { value: copyValue(item, depth + 1), enumerable: true, writable: true, configurable: true })
    }
    return copy
  }
  return null
}

/**
 * JSON-safe deep snapshot of an arbitrary command value. Every property is
 * read exactly once, so the snapshot is a stable value even if the input has
 * getters or is a proxy. Values JSON cannot represent (functions, symbols,
 * bigints, non-finite numbers, class instances, excessive nesting) become
 * null and undefined properties are dropped. If reading the input throws,
 * the whole snapshot is null. The engine parses and logs this snapshot, so
 * the logged command is exactly the command that was executed.
 */
export function copyCommand(value: unknown): unknown {
  try {
    return copyValue(value, 0)
  } catch {
    return null
  }
}

export class EventLog {
  readonly #events: NavigationEvent[] = []
  #view: readonly NavigationEvent[] | null = null

  /**
   * Frozen snapshot of the log. Rebuilt (O(n)) on the first read after an
   * append, so callers can neither mutate the log nor see later appends
   * through an array they already hold.
   */
  get events(): readonly NavigationEvent[] {
    this.#view ??= Object.freeze(this.#events.slice())
    return this.#view
  }

  get size(): number {
    return this.#events.length
  }

  append(draft: EventDraft): NavigationEvent {
    const event: NavigationEvent = { seq: this.#events.length + 1, ...draft }
    this.#events.push(deepFreeze(event))
    this.#view = null
    return event
  }
}
