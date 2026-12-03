import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  cloneHashMap,
  createHashMap,
  hashMapDelete,
  hashMapGet,
  hashMapHas,
  hashMapKeys,
  hashMapSet,
  hashMapValues,
  hashString,
  verifyHashMap,
} from '../engine/hashMap'

describe('hashString', () => {
  it('is deterministic and returns an unsigned 32-bit integer', () => {
    expect(hashString('tab-1')).toBe(hashString('tab-1'))
    expect(hashString('tab-1')).not.toBe(hashString('tab-2'))
    const h = hashString('entry-123')
    expect(Number.isInteger(h)).toBe(true)
    expect(h).toBeGreaterThanOrEqual(0)
    expect(h).toBeLessThan(2 ** 32)
  })
})

describe('HashMap', () => {
  it('returns undefined for missing keys', () => {
    const map = createHashMap<number>()
    expect(hashMapGet(map, 'missing')).toBeUndefined()
    expect(hashMapHas(map, 'missing')).toBe(false)
    expect(map.size).toBe(0)
  })

  it('stores, replaces and deletes values', () => {
    const map = createHashMap<string>()
    hashMapSet(map, 'a', 'one')
    hashMapSet(map, 'a', 'uno')
    expect(map.size).toBe(1)
    expect(hashMapGet(map, 'a')).toBe('uno')
    expect(hashMapDelete(map, 'a')).toBe(true)
    expect(hashMapDelete(map, 'a')).toBe(false)
    expect(hashMapHas(map, 'a')).toBe(false)
    expect(map.size).toBe(0)
  })

  it('grows past its initial capacity without losing entries', () => {
    const map = createHashMap<number>()
    const initialCapacity = map.buckets.length
    for (let i = 0; i < 200; i++) hashMapSet(map, `k-${i}`, i)
    expect(map.buckets.length).toBeGreaterThan(initialCapacity)
    expect(map.size).toBe(200)
    for (let i = 0; i < 200; i++) expect(hashMapGet(map, `k-${i}`)).toBe(i)
    expect(verifyHashMap(map)).toEqual([])
  })

  it('lists keys and values consistently', () => {
    const map = createHashMap<number>()
    hashMapSet(map, 'x', 1)
    hashMapSet(map, 'y', 2)
    expect([...hashMapKeys(map)].sort()).toEqual(['x', 'y'])
    expect([...hashMapValues(map)].sort()).toEqual([1, 2])
  })

  it('clones into an independent map', () => {
    const map = createHashMap<{ n: number }>()
    hashMapSet(map, 'a', { n: 1 })
    const copy = cloneHashMap(map, (v) => ({ ...v }))
    const copied = hashMapGet(copy, 'a')
    if (copied) copied.n = 99
    hashMapSet(copy, 'b', { n: 2 })
    expect(hashMapGet(map, 'a')).toEqual({ n: 1 })
    expect(hashMapHas(map, 'b')).toBe(false)
  })

  it('produces identical layouts for identical operation sequences', () => {
    const build = () => {
      const map = createHashMap<number>()
      for (let i = 0; i < 50; i++) hashMapSet(map, `k-${i}`, i)
      for (let i = 0; i < 50; i += 3) hashMapDelete(map, `k-${i}`)
      return map
    }
    expect(build()).toEqual(build())
  })

  it('verifyHashMap reports a size mismatch and a misplaced key', () => {
    const map = createHashMap<number>()
    hashMapSet(map, 'a', 1)
    map.size = 5
    expect(verifyHashMap(map).length).toBeGreaterThan(0)

    const other = createHashMap<number>()
    hashMapSet(other, 'a', 1)
    const home = hashString('a') % other.buckets.length
    const wrong = (home + 1) % other.buckets.length
    const moved = other.buckets[home]?.pop()
    if (moved) other.buckets[wrong]?.push(moved)
    expect(verifyHashMap(other).length).toBeGreaterThan(0)
  })
})

describe('HashMap edge cases', () => {
  /** Keys that all land in bucket 0 of a map with `capacity` buckets. */
  function collidingKeys(capacity: number, count: number): string[] {
    const keys: string[] = []
    for (let i = 0; keys.length < count; i++) {
      if (hashString(`c${i}`) % capacity === 0) keys.push(`c${i}`)
    }
    return keys
  }

  it('chains colliding keys and deletes from the middle of a chain', () => {
    const map = createHashMap<number>(64)
    const keys = collidingKeys(64, 5)
    keys.forEach((key, i) => hashMapSet(map, key, i))
    expect(map.buckets[0]).toHaveLength(5)
    expect(hashMapDelete(map, keys[2]!)).toBe(true)
    expect(hashMapGet(map, keys[2]!)).toBeUndefined()
    for (const i of [0, 1, 3, 4]) expect(hashMapGet(map, keys[i]!)).toBe(i)
    expect(verifyHashMap(map)).toEqual([])
  })

  it('handles empty, prototype-like, unicode and very long keys', () => {
    const keys = ['', '__proto__', 'constructor', 'hasOwnProperty', 'toString', '\u{1F600}', '\uD800', 'k'.repeat(10_000)]
    const map = createHashMap<number>()
    keys.forEach((key, i) => hashMapSet(map, key, i))
    keys.forEach((key, i) => expect(hashMapGet(map, key)).toBe(i))
    expect(hashMapHas(map, 'valueOf')).toBe(false)
    expect(map.size).toBe(keys.length)
    expect(verifyHashMap(map)).toEqual([])
  })

  it('rejects an invalid initial capacity', () => {
    for (const capacity of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createHashMap(capacity)).toThrow(RangeError)
    }
  })

  it('verifyHashMap reports malformed bucket entries instead of throwing', () => {
    const map = createHashMap<number>()
    ;(map.buckets[0] as unknown[]).push(null)
    map.size = 1
    expect(() => verifyHashMap(map)).not.toThrow()
    expect(verifyHashMap(map).length).toBeGreaterThan(0)
  })

  it('behaves like a built-in Map under random operation sequences', () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('set' as const), key: fc.string({ maxLength: 4 }), value: fc.integer() }),
      fc.record({ kind: fc.constant('delete' as const), key: fc.string({ maxLength: 4 }) }),
    )
    fc.assert(
      fc.property(fc.array(op, { size: 'max', maxLength: 300 }), (ops) => {
        const map = createHashMap<number>()
        const model = new Map<string, number>()
        for (const o of ops) {
          if (o.kind === 'set') {
            hashMapSet(map, o.key, o.value)
            model.set(o.key, o.value)
          } else {
            expect(hashMapDelete(map, o.key)).toBe(model.delete(o.key))
          }
        }
        expect(map.size).toBe(model.size)
        for (const [key, value] of model) expect(hashMapGet(map, key)).toBe(value)
        expect([...hashMapKeys(map)].sort()).toEqual([...model.keys()].sort())
        expect(verifyHashMap(map)).toEqual([])
      }),
      { numRuns: 200 },
    )
  })
})
