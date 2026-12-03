import type { TabId } from '../types/browser'
import type { BranchId, EntryId } from '../types/history'
import { MAX_URL_LENGTH } from './constants'

export type IdKind = 'tab' | 'entry' | 'branch'

const ID_PATTERN = /^(tab|entry|branch)-([1-9][0-9]*)$/

export const formatTabId = (n: number): TabId => `tab-${n}`
export const formatEntryId = (n: number): EntryId => `entry-${n}`
export const formatBranchId = (n: number): BranchId => `branch-${n}`

/** Returns the numeric part of an identifier of the given kind, or null if malformed. */
export function parseId(value: unknown, kind: IdKind): number | null {
  if (typeof value !== 'string') return null
  const match = ID_PATTERN.exec(value)
  if (!match || match[1] !== kind) return null
  const n = Number(match[2])
  return Number.isSafeInteger(n) ? n : null
}

export function isTabId(value: unknown): value is TabId {
  return parseId(value, 'tab') !== null
}

export function isBranchId(value: unknown): value is BranchId {
  return parseId(value, 'branch') !== null
}

/** `scheme:rest` with no whitespace; the scheme follows RFC 3986. */
const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\S+$/i

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Trims the input and returns it if it is an acceptable navigation URL,
 * otherwise null. Deliberately syntactic and environment-independent: it
 * does not use the platform URL parser, so results are identical everywhere.
 */
export function normalizeUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const url = input.trim()
  if (url.length === 0 || url.length > MAX_URL_LENGTH) return null
  if (hasControlCharacter(url) || !URL_PATTERN.test(url)) return null
  return url
}

/** Recursively freezes plain data (objects and arrays) in place and returns it. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}
