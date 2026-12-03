/**
 * Consistency validation, in two deliberately separate layers.
 *
 * Structural invariants (`validateState`) hold for every committed state
 * regardless of how it was reached. They read hash-map buckets directly
 * into local lookup tables, so a corrupted hash map cannot hide entries,
 * and they never throw: malformed input becomes a violation.
 *
 * Transition rules (`validateTransition`) check that a specific command
 * produced the specific result it should have. They re-derive the expected
 * post-state from the pre-state using plain arrays and index arithmetic
 * (no linked-list pointers, stacks or engine helpers) and compare it with
 * the actual post-state section by section.
 */
import type { BrowserState, IdCounters, TabId, TabNode } from '../types/browser'
import type { Command, Violation } from '../types/events'
import type { ArchivedBranch, EntryId, NavigationEntry, TabHistory } from '../types/history'
import { NEW_TAB_URL } from '../utils/constants'
import { type IdKind, normalizeUrl, parseId } from '../utils/helpers'
import { verifyHashMap } from './hashMap'

type Report = (code: string, message: string) => void

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Reads every bucket entry into a lookup table without relying on the hash function. */
function indexBuckets<V>(map: { buckets: { key: string; value: V }[][] }): Map<string, V> {
  const index = new Map<string, V>()
  for (const bucket of map.buckets) {
    // Malformed entries are reported by verifyHashMap; skip them here so validation can continue.
    for (const entry of bucket as unknown[]) {
      if (isRecord(entry) && typeof entry.key === 'string') index.set(entry.key, entry.value as V)
    }
  }
  return index
}

function isHashMapShape(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.buckets) && typeof value.size === 'number'
}

// ---------------------------------------------------------------------------
// Structural invariants
// ---------------------------------------------------------------------------

export function validateState(state: BrowserState): Violation[] {
  const violations: Violation[] = []
  const report: Report = (code, message) => violations.push({ kind: 'structural', code, message })
  try {
    checkStructure(state, report)
  } catch (error) {
    report('MALFORMED_STATE', `validation aborted on malformed data: ${describeError(error)}`)
  }
  return violations
}

function checkStructure(state: BrowserState, report: Report): void {
  if (!isRecord(state)) return report('MALFORMED_STATE', 'state is not an object')
  if (!isRecord(state.counters)) return report('MALFORMED_STATE', 'counters are missing')
  if (!isHashMapShape(state.tabs)) return report('MALFORMED_STATE', 'tabs is not a hash map')
  if (!isHashMapShape(state.entries)) return report('MALFORMED_STATE', 'entries is not a hash map')
  if (!Array.isArray(state.archive)) return report('MALFORMED_STATE', 'archive is not an array')

  const { counters } = state
  for (const key of ['nextTabId', 'nextEntryId', 'nextBranchId'] as const) {
    if (!Number.isSafeInteger(counters[key]) || counters[key] < 1) {
      report('INVALID_COUNTER', `${key} must be a positive integer, got ${String(counters[key])}`)
    }
  }
  for (const problem of verifyHashMap(state.tabs)) report('HASH_MAP_CORRUPT', `tabs: ${problem}`)
  for (const problem of verifyHashMap(state.entries)) report('HASH_MAP_CORRUPT', `entries: ${problem}`)

  const tabs = indexBuckets(state.tabs)
  const entries = indexBuckets(state.entries)
  checkTabRing(state, tabs, report)
  checkEntries(state, tabs, entries, report)
}

function checkId(value: unknown, kind: IdKind, counter: number, label: string, report: Report): void {
  const n = parseId(value, kind)
  if (n === null) report('INVALID_ID', `${label}: ${String(value)} is not a valid ${kind} ID`)
  else if (n >= counter) report('ID_NOT_BELOW_COUNTER', `${label}: ${String(value)} is not below the ${kind} counter ${counter}`)
}

function traverse(tabs: Map<string, TabNode>, head: string, link: 'nextId' | 'prevId'): { visited: number; returned: boolean } {
  const visited = new Set<string>()
  let id: string = head
  for (let step = 0; step < tabs.size; step++) {
    const node = tabs.get(id)
    if (!node || visited.has(id)) break
    visited.add(id)
    id = node[link]
  }
  return { visited: visited.size, returned: id === head }
}

function checkTabRing(state: BrowserState, tabs: Map<string, TabNode>, report: Report): void {
  if (tabs.size === 0) return report('NO_TABS', 'there are no open tabs')

  for (const [key, node] of tabs) {
    if (!isRecord(node)) {
      report('MALFORMED_STATE', `tab entry ${key} is not an object`)
      continue
    }
    if (node.id !== key) report('TAB_KEY_MISMATCH', `tab stored under ${key} has id ${String(node.id)}`)
    checkId(key, 'tab', state.counters.nextTabId, `tab ${key}`, report)
    for (const [link, back] of [['nextId', 'prevId'], ['prevId', 'nextId']] as const) {
      const other = tabs.get(node[link])
      if (!other) report('BROKEN_TAB_LINK', `tab ${key}.${link} points to missing tab ${String(node[link])}`)
      else if (other[back] !== key) {
        report('NON_RECIPROCAL_TAB_LINK', `tab ${key}.${link} is ${node[link]}, but ${node[link]}.${back} is ${String(other[back])}`)
      }
    }
  }

  const headExists = tabs.has(state.headTabId)
  if (!headExists) report('HEAD_TAB_MISSING', `head tab ${String(state.headTabId)} does not exist`)
  if (!tabs.has(state.activeTabId)) report('ACTIVE_TAB_MISSING', `active tab ${String(state.activeTabId)} does not exist`)
  if (!headExists) return

  for (const link of ['nextId', 'prevId'] as const) {
    const { visited, returned } = traverse(tabs, state.headTabId, link)
    if (visited !== tabs.size || !returned) {
      report('RING_TRAVERSAL_MISMATCH', `following ${link} from the head reaches ${visited} of ${tabs.size} tabs${returned ? '' : ' without returning to the head'}`)
    }
  }
}

function checkEntries(
  state: BrowserState,
  tabs: Map<string, TabNode>,
  entries: Map<string, NavigationEntry>,
  report: Report,
): void {
  for (const [key, entry] of entries) {
    if (!isRecord(entry)) {
      report('MALFORMED_STATE', `entry ${key} is not an object`)
      continue
    }
    if (entry.id !== key) report('ENTRY_KEY_MISMATCH', `entry stored under ${key} has id ${String(entry.id)}`)
    checkId(key, 'entry', state.counters.nextEntryId, `entry ${key}`, report)
    if (normalizeUrl(entry.url) !== entry.url) report('INVALID_ENTRY_URL', `entry ${key} has invalid URL ${JSON.stringify(entry.url)}`)
    if (entry.parentId !== null && parseId(entry.parentId, 'entry') === null) {
      report('INVALID_PARENT', `entry ${key} has malformed parent ${String(entry.parentId)}`)
    }
  }

  const references = new Map<string, number>()
  /** Checks that `ids` form a parent chain hanging off `firstParent`, all owned by `tabId`. */
  const checkChain = (ids: readonly EntryId[], firstParent: EntryId | null, tabId: string, label: string): void => {
    ids.forEach((id, i) => {
      references.set(id, (references.get(id) ?? 0) + 1)
      const entry = entries.get(id)
      if (!entry) return report('ENTRY_MISSING', `${label} references missing entry ${String(id)}`)
      if (entry.tabId !== tabId) report('ENTRY_TAB_MISMATCH', `${label} references ${id}, which belongs to ${String(entry.tabId)}`)
      const expected = i === 0 ? firstParent : ids[i - 1]
      if (entry.parentId !== expected) {
        report('INVALID_PARENT', `${label}: parent of ${id} is ${String(entry.parentId)}, expected ${String(expected)}`)
      }
    })
  }

  for (const [tabId, node] of tabs) {
    const history: unknown = isRecord(node) ? node.history : undefined
    if (!isRecord(history) || !Array.isArray(history.back) || !Array.isArray(history.forward) || typeof history.current !== 'string') {
      report('MALFORMED_STATE', `tab ${tabId} has a malformed history`)
      continue
    }
    const { back, current, forward } = history as unknown as TabHistory
    // Linear history, oldest first: each entry's parent is its predecessor.
    checkChain([...back, current, ...[...forward].reverse()], null, tabId, `tab ${tabId} history`)
  }

  let previousBranch = 0
  for (const branch of state.archive as unknown[]) {
    if (!isRecord(branch) || !Array.isArray(branch.entryIds)) {
      report('MALFORMED_STATE', 'archive contains a malformed branch')
      continue
    }
    const { id, tabId, forkEntryId, replacedByEntryId, entryIds } = branch as unknown as ArchivedBranch
    const label = `branch ${String(id)}`
    const n = parseId(id, 'branch')
    if (n === null) report('INVALID_BRANCH', `${label} has a malformed ID`)
    else {
      if (n >= state.counters.nextBranchId) report('ID_NOT_BELOW_COUNTER', `${label} is not below the branch counter`)
      if (n <= previousBranch) report('INVALID_BRANCH', `${label} is duplicated or out of order`)
      previousBranch = n
    }
    if (!tabs.has(tabId)) report('INVALID_BRANCH', `${label} belongs to tab ${String(tabId)}, which is not open`)
    if (entryIds.length === 0) report('INVALID_BRANCH', `${label} is empty`)
    const fork = entries.get(forkEntryId)
    if (!fork) report('INVALID_BRANCH', `${label} fork entry ${String(forkEntryId)} does not exist`)
    else if (fork.tabId !== tabId) report('INVALID_BRANCH', `${label} fork entry belongs to another tab`)
    const replacement = entries.get(replacedByEntryId)
    if (!replacement) report('INVALID_BRANCH', `${label} replacement entry ${String(replacedByEntryId)} does not exist`)
    else if (replacement.tabId !== tabId || replacement.parentId !== forkEntryId) {
      report('INVALID_BRANCH', `${label} replacement entry is not a sibling branch from the fork`)
    }
    if (entryIds.includes(forkEntryId) || entryIds.includes(replacedByEntryId)) {
      report('INVALID_BRANCH', `${label} contains its own fork or replacement entry`)
    }
    checkChain(entryIds, forkEntryId, tabId, label)
  }

  for (const [id, count] of references) {
    if (count > 1) report('DUPLICATE_ENTRY_REFERENCE', `entry ${id} is referenced ${count} times`)
  }
  for (const id of entries.keys()) {
    if (!references.has(id)) report('ORPHAN_ENTRY', `entry ${id} is not referenced by any history or branch`)
  }
}

// ---------------------------------------------------------------------------
// Transition rules
// ---------------------------------------------------------------------------

interface Snapshot {
  order: TabId[]
  active: TabId
  histories: Map<TabId, TabHistory>
  entries: Map<string, NavigationEntry>
  archive: ArchivedBranch[]
  counters: IdCounters
}

/** Array-based copy of a structurally valid state. */
function snapshot(state: BrowserState): Snapshot {
  const tabs = indexBuckets(state.tabs)
  const order: TabId[] = []
  for (let id = state.headTabId; order.length < tabs.size; ) {
    const node = tabs.get(id)
    if (!node) throw new Error(`ring references missing tab ${id}`)
    order.push(id)
    id = node.nextId
  }
  const histories = new Map<TabId, TabHistory>()
  for (const id of order) {
    const { history } = tabs.get(id)!
    histories.set(id, { back: [...history.back], current: history.current, forward: [...history.forward] })
  }
  return {
    order,
    active: state.activeTabId,
    histories,
    entries: new Map([...indexBuckets(state.entries)].map(([k, e]) => [k, { ...e }])),
    archive: state.archive.map((b) => ({ ...b, entryIds: [...b.entryIds] })),
    counters: { ...state.counters },
  }
}

const entryId = (n: number): EntryId => `entry-${n}`

function copySnapshot(s: Snapshot): Snapshot {
  return {
    order: [...s.order],
    active: s.active,
    histories: new Map([...s.histories].map(([id, h]) => [id, { back: [...h.back], current: h.current, forward: [...h.forward] }])),
    entries: new Map([...s.entries].map(([k, e]) => [k, { ...e }])),
    archive: s.archive.map((b) => ({ ...b, entryIds: [...b.entryIds] })),
    counters: { ...s.counters },
  }
}

/**
 * The post-state the command must produce, derived with plain array
 * operations. `focus` is the tab whose history the command may change.
 */
function deriveExpected(before: Snapshot, command: Command): { expected: Snapshot; focus: TabId | null } {
  const e = copySnapshot(before)
  const n = e.order.length
  const activeIndex = e.order.indexOf(e.active)
  const history = e.histories.get(e.active)!
  const historyCommand = command.type === 'VISIT' || command.type === 'BACK' || command.type === 'FORWARD'
  const focus = historyCommand ? e.active : null

  switch (command.type) {
    case 'VISIT': {
      if (e.entries.get(history.current)?.url === command.url) break
      const newId = entryId(e.counters.nextEntryId++)
      e.entries.set(newId, { id: newId, tabId: e.active, url: command.url, parentId: history.current })
      if (history.forward.length > 0) {
        e.archive.push({
          id: `branch-${e.counters.nextBranchId++}`,
          tabId: e.active,
          forkEntryId: history.current,
          replacedByEntryId: newId,
          entryIds: [...history.forward].reverse(),
        })
      }
      e.histories.set(e.active, { back: [...history.back, history.current], current: newId, forward: [] })
      break
    }
    case 'BACK': {
      if (history.back.length === 0) break
      e.histories.set(e.active, {
        back: history.back.slice(0, -1),
        current: history.back[history.back.length - 1]!,
        forward: [...history.forward, history.current],
      })
      break
    }
    case 'FORWARD': {
      if (history.forward.length === 0) break
      e.histories.set(e.active, {
        back: [...history.back, history.current],
        current: history.forward[history.forward.length - 1]!,
        forward: history.forward.slice(0, -1),
      })
      break
    }
    case 'OPEN_TAB': {
      const tabId: TabId = `tab-${e.counters.nextTabId++}`
      const newId = entryId(e.counters.nextEntryId++)
      e.entries.set(newId, { id: newId, tabId, url: command.url ?? NEW_TAB_URL, parentId: null })
      e.histories.set(tabId, { back: [], current: newId, forward: [] })
      e.order.push(tabId)
      e.active = tabId
      return { expected: e, focus: tabId }
    }
    case 'CLOSE_TAB': {
      const target = command.tabId ?? e.active
      const index = e.order.indexOf(target)
      if (index === -1 || n === 1) break
      if (target === e.active) e.active = index < n - 1 ? e.order[index + 1]! : e.order[index - 1]!
      e.order.splice(index, 1)
      e.histories.delete(target)
      for (const [key, entry] of [...e.entries]) if (entry.tabId === target) e.entries.delete(key)
      e.archive = e.archive.filter((branch) => branch.tabId !== target)
      break
    }
    case 'SWITCH_TAB':
      if (e.order.includes(command.tabId)) e.active = command.tabId
      break
    case 'NEXT_TAB':
      e.active = e.order[(activeIndex + 1) % n]!
      break
    case 'PREVIOUS_TAB':
      e.active = e.order[(activeIndex - 1 + n) % n]!
      break
  }
  return { expected: e, focus }
}

function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!isRecord(a) || !isRecord(b) || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]))
}

/**
 * Checks that `after` is exactly the state `command` must produce from
 * `before`. Both states must already be structurally valid. For commands
 * that should be no-ops, the expected post-state equals the pre-state.
 */
export function validateTransition(before: BrowserState, after: BrowserState, command: Command): Violation[] {
  const violations: Violation[] = []
  const report: Report = (code, message) => violations.push({ kind: 'transition', code, message })
  try {
    const { expected, focus } = deriveExpected(snapshot(before), command)
    const actual = snapshot(after)
    const label = command.type

    if (!sameData(actual.order, expected.order)) {
      report('TAB_RING_CHANGED', `${label}: tab order is [${actual.order.join(', ')}], expected [${expected.order.join(', ')}]`)
    }
    if (actual.active !== expected.active) {
      report('ACTIVE_TAB_INCORRECT', `${label}: active tab is ${actual.active}, expected ${expected.active}`)
    }
    for (const id of new Set([...expected.histories.keys(), ...actual.histories.keys()])) {
      if (!sameData(actual.histories.get(id), expected.histories.get(id))) {
        if (id === focus) report('HISTORY_INCORRECT', `${label}: history of ${id} differs from the expected result`)
        else report('UNRELATED_TAB_CHANGED', `${label}: history of unrelated tab ${id} changed`)
      }
    }
    const entryKeys = new Set([...expected.entries.keys(), ...actual.entries.keys()])
    for (const id of entryKeys) {
      if (!sameData(actual.entries.get(id), expected.entries.get(id))) {
        report('ENTRIES_INCORRECT', `${label}: entry ${id} is not as expected`)
      }
    }
    if (!sameData(actual.archive, expected.archive)) {
      report('ARCHIVE_INCORRECT', `${label}: branch archive differs from the expected result`)
    }
    if (!sameData(actual.counters, expected.counters)) {
      report('COUNTERS_INCORRECT', `${label}: identifier counters differ from the expected result`)
    }
  } catch (error) {
    report('TRANSITION_CHECK_FAILED', `could not compare states: ${describeError(error)}`)
  }
  return violations
}
