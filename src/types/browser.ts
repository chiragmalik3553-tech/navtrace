import type { HashMap } from '../engine/hashMap'
import type { ArchivedBranch, NavigationEntry, TabHistory } from './history'

/** Deterministic tab identifier, allocated from a counter. */
export type TabId = `tab-${number}`

/** Node of the circular doubly linked list of tabs. Links are tab IDs resolved through `BrowserState.tabs`. */
export interface TabNode {
  id: TabId
  prevId: TabId
  nextId: TabId
  history: TabHistory
}

/** Next number to allocate for each identifier kind. Never decreases; IDs are never reused. */
export interface IdCounters {
  nextTabId: number
  nextEntryId: number
  nextBranchId: number
}

/**
 * The complete engine state. Plain data only: it can be cloned, frozen,
 * serialized and compared structurally. Committed states are deep-frozen.
 */
export interface BrowserState {
  /** Hash map from tab ID to its node in the circular list. */
  tabs: HashMap<TabNode>
  /** First tab in display order; the ring is traversed from here. */
  headTabId: TabId
  activeTabId: TabId
  /** Every live and archived navigation entry of every open tab. */
  entries: HashMap<NavigationEntry>
  /** Discarded forward branches, ordered by creation. */
  archive: ArchivedBranch[]
  counters: IdCounters
}
