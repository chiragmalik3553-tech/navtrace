/**
 * Deterministic checksum of the logical engine state, for verifying future
 * replays. Hash-map contents are sorted by key so the digest does not depend
 * on bucket layout. Non-cryptographic: two 32-bit FNV-1a passes with
 * different offset bases, concatenated. The passes are correlated (their
 * lowest bits are identical functions of the input), so the effective
 * strength is below 64 bits. It detects accidental divergence; it does not
 * resist deliberate collisions.
 */
import type { BrowserState } from '../types/browser'
import type { HashMap } from './hashMap'

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function sortedPairs(map: HashMap<unknown>): [string, unknown][] {
  return map.buckets
    .flatMap((bucket) => bucket.map((entry): [string, unknown] => [entry.key, entry.value]))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

function fnv1a(text: string, basis: number): string {
  let hash = basis
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Returns a 16-hex-digit digest, or 'unreadable' if the state cannot be traversed. */
export function stateDigest(state: BrowserState): string {
  let text: string
  try {
    text = canonicalJson({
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
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193)
}
