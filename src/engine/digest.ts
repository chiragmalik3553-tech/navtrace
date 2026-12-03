/**
 * Deterministic checksums for states, commands and events.
 *
 * Non-cryptographic: two 32-bit FNV-1a passes with different offset bases,
 * concatenated into 16 hex digits. The passes are correlated (their lowest
 * bits are identical functions of the input), so the effective strength is
 * below 64 bits. Checksums detect accidental divergence and casual edits;
 * they do not resist deliberate collisions and prove nothing about
 * authenticity. Anyone who can edit a record can recompute its checksums.
 */
import type { BrowserState } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import type { HashMap } from './hashMap'

/** JSON with object keys sorted, so equal plain data always serializes identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function fnv1a(text: string, basis: number): string {
  let hash = basis
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** 16-hex-digit checksum of the canonical JSON form of plain data. */
export function checksum(value: unknown): string {
  const text = canonicalJson(value)
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193)
}

function sortedPairs(map: HashMap<unknown>): [string, unknown][] {
  return map.buckets
    .flatMap((bucket) => bucket.map((entry): [string, unknown] => [entry.key, entry.value]))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Checksum of the logical state. Hash-map contents are sorted by key, so the
 * digest does not depend on bucket layout. Returns 'unreadable' if the state
 * cannot be traversed.
 */
export function stateDigest(state: BrowserState): string {
  try {
    return checksum({
      tabs: sortedPairs(state.tabs),
      headTabId: state.headTabId,
      activeTabId: state.activeTabId,
      entries: sortedPairs(state.entries),
      archive: state.archive,
      counters: state.counters,
    })
  } catch {
    return 'unreadable'
  }
}

/**
 * Chained checksum of an event: covers every other field of the event and
 * the previous event's digest (the initial state's digest for event 1), so
 * editing, deleting or reordering any recorded event breaks the chain.
 */
export function computeEventDigest(event: Omit<NavigationEvent, 'eventDigest'>, previousEventDigest: string): string {
  return checksum({ previousEventDigest, event })
}
