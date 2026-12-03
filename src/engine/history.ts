/**
 * Per-tab history operations (VISIT, BACK, FORWARD). Each mutates the
 * candidate state it is given and reports what happened.
 */
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { NoopReason } from '../types/events'
import type { EntryId } from '../types/history'
import { formatEntryId } from '../utils/helpers'
import { archiveForwardBranch } from './branchManager'
import { hashMapDelete, hashMapGet, hashMapSet } from './hashMap'
import { stackIsEmpty, stackPop, stackPush } from './stack'

export type HistoryResult = { kind: 'applied' } | { kind: 'noop'; reason: NoopReason }

/** Allocates the next entry ID and stores a new entry. */
export function createEntry(
  state: BrowserState,
  tabId: TabId,
  url: string,
  parentId: EntryId | null,
): EntryId {
  const id = formatEntryId(state.counters.nextEntryId++)
  hashMapSet(state.entries, id, { id, tabId, url, parentId })
  return id
}

/** Deletes every entry of the tab's live history. O(H) for H live entries. */
export function discardHistory(state: BrowserState, tab: TabNode): void {
  const { back, current, forward } = tab.history
  for (const id of [...back, current, ...forward]) hashMapDelete(state.entries, id)
}

/**
 * Navigates the tab to `url` (already normalized). Visiting the current URL
 * is a no-op. Otherwise the current entry is pushed onto the back stack and
 * any forward history is moved to the branch archive.
 */
export function visit(state: BrowserState, tab: TabNode, url: string): HistoryResult {
  const current = hashMapGet(state.entries, tab.history.current)
  if (current?.url === url) return { kind: 'noop', reason: 'SAME_URL_AS_CURRENT' }

  const entryId = createEntry(state, tab.id, url, tab.history.current)
  if (!stackIsEmpty(tab.history.forward)) archiveForwardBranch(state, tab, entryId)
  stackPush(tab.history.back, tab.history.current)
  tab.history.current = entryId
  return { kind: 'applied' }
}

export function goBack(tab: TabNode): HistoryResult {
  const target = stackPop(tab.history.back)
  if (target === undefined) return { kind: 'noop', reason: 'BACK_STACK_EMPTY' }
  stackPush(tab.history.forward, tab.history.current)
  tab.history.current = target
  return { kind: 'applied' }
}

export function goForward(tab: TabNode): HistoryResult {
  const target = stackPop(tab.history.forward)
  if (target === undefined) return { kind: 'noop', reason: 'FORWARD_STACK_EMPTY' }
  stackPush(tab.history.back, tab.history.current)
  tab.history.current = target
  return { kind: 'applied' }
}
