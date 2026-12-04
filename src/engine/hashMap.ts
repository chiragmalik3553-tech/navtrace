/**
 * Separate-chaining hash map keyed by strings, stored as plain data
 * (arrays and objects only) so that it can be cloned, frozen, serialized
 * and compared structurally. All operations are deterministic: the same
 * sequence of operations always yields the same bucket layout.
 *
 * Copy-on-write buckets: a map may share frozen bucket arrays (and their
 * frozen entries) with an immutable map it was derived from. Writes never
 * modify a frozen bucket or entry: hashMapSet and hashMapDelete first
 * replace a frozen bucket with a private copy, and an existing key gets a
 * new entry object instead of an in-place update. Maps without frozen
 * buckets behave exactly as before.
 */
import { HASH_MAP_INITIAL_CAPACITY, HASH_MAP_MAX_LOAD_FACTOR } from '../utils/constants'

export interface HashEntry<V> {
  key: string
  value: V
}

export interface HashMap<V> {
  buckets: HashEntry<V>[][]
  size: number
}

/** 32-bit FNV-1a over UTF-16 code units. */
export function hashString(key: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function emptyBuckets<V>(capacity: number): HashEntry<V>[][] {
  const buckets: HashEntry<V>[][] = []
  for (let i = 0; i < capacity; i++) buckets.push([])
  return buckets
}

function bucketFor<V>(map: HashMap<V>, key: string): HashEntry<V>[] {
  const bucket = map.buckets[hashString(key) % map.buckets.length]
  if (bucket === undefined) throw new Error('HashMap has no buckets')
  return bucket
}

export function createHashMap<V>(capacity: number = HASH_MAP_INITIAL_CAPACITY): HashMap<V> {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new RangeError(`hash map capacity must be a positive integer, got ${capacity}`)
  }
  return { buckets: emptyBuckets<V>(capacity), size: 0 }
}

export function hashMapGet<V>(map: HashMap<V>, key: string): V | undefined {
  for (const entry of bucketFor(map, key)) {
    if (entry.key === key) return entry.value
  }
  return undefined
}

export function hashMapHas<V>(map: HashMap<V>, key: string): boolean {
  return bucketFor(map, key).some((entry) => entry.key === key)
}

function resize<V>(map: HashMap<V>, capacity: number): void {
  const old = map.buckets
  map.buckets = emptyBuckets<V>(capacity)
  for (const bucket of old) {
    for (const entry of bucket) bucketFor(map, entry.key).push(entry)
  }
}

/** The bucket for `key`, replaced by a private copy first if it is frozen (shared). */
function writableBucket<V>(map: HashMap<V>, key: string): HashEntry<V>[] {
  const index = hashString(key) % map.buckets.length
  const bucket = map.buckets[index]
  if (bucket === undefined) throw new Error('HashMap has no buckets')
  if (!Object.isFrozen(bucket)) return bucket
  const copy = [...bucket]
  map.buckets[index] = copy
  return copy
}

export function hashMapSet<V>(map: HashMap<V>, key: string, value: V): void {
  const index = bucketFor(map, key).findIndex((entry) => entry.key === key)
  const bucket = writableBucket(map, key)
  if (index !== -1) {
    bucket[index] = { key, value }
    return
  }
  bucket.push({ key, value })
  map.size++
  if (map.size / map.buckets.length > HASH_MAP_MAX_LOAD_FACTOR) {
    resize(map, map.buckets.length * 2)
  }
}

export function hashMapDelete<V>(map: HashMap<V>, key: string): boolean {
  const index = bucketFor(map, key).findIndex((entry) => entry.key === key)
  if (index === -1) return false
  writableBucket(map, key).splice(index, 1)
  map.size--
  return true
}

/** Keys in bucket order (deterministic, but not insertion order). */
export function hashMapKeys<V>(map: HashMap<V>): string[] {
  return map.buckets.flatMap((bucket) => bucket.map((entry) => entry.key))
}

/** Values in bucket order (deterministic, but not insertion order). */
export function hashMapValues<V>(map: HashMap<V>): V[] {
  return map.buckets.flatMap((bucket) => bucket.map((entry) => entry.value))
}

export function cloneHashMap<V>(map: HashMap<V>, cloneValue: (value: V) => V): HashMap<V> {
  return {
    buckets: map.buckets.map((bucket) =>
      bucket.map((entry) => ({ key: entry.key, value: cloneValue(entry.value) })),
    ),
    size: map.size,
  }
}

/**
 * Checks the internal consistency of a hash map that may have been
 * corrupted: every key sits in the bucket its hash selects, keys are unique
 * and the recorded size matches the stored entry count.
 */
export function verifyHashMap(map: HashMap<unknown>): string[] {
  const problems: string[] = []
  if (!Array.isArray(map.buckets) || map.buckets.length === 0) {
    return ['hash map has no bucket array']
  }
  const seen = new Set<string>()
  let count = 0
  map.buckets.forEach((bucket, index) => {
    if (!Array.isArray(bucket)) {
      problems.push(`bucket ${index} is not an array`)
      return
    }
    for (const entry of bucket as unknown[]) {
      count++
      if (typeof entry !== 'object' || entry === null || !('key' in entry) || typeof entry.key !== 'string') {
        problems.push(`bucket ${index} contains a malformed entry`)
        continue
      }
      if (hashString(entry.key) % map.buckets.length !== index) {
        problems.push(`key "${entry.key}" is stored in bucket ${index}, not its hash bucket`)
      }
      if (seen.has(entry.key)) problems.push(`key "${entry.key}" is stored more than once`)
      seen.add(entry.key)
    }
  })
  if (count !== map.size) problems.push(`recorded size ${map.size} but ${count} entries are stored`)
  return problems
}
