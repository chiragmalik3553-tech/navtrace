import type { TabId } from './browser'

/** Deterministic navigation-entry identifier, allocated from a counter. */
export type EntryId = `entry-${number}`

/** Deterministic archived-branch identifier, allocated from a counter. */
export type BranchId = `branch-${number}`

/** One page visit. Entries are never reused; revisiting a URL creates a new entry. */
export interface NavigationEntry {
  id: EntryId
  tabId: TabId
  url: string
  /** The entry that was current in the same tab when this one was visited; null for a tab's first entry. */
  parentId: EntryId | null
}

/**
 * Per-tab history. Both stacks keep their top at the end of the array:
 * `back.at(-1)` is the page Back returns to, `forward.at(-1)` is the page
 * Forward returns to.
 */
export interface TabHistory {
  back: EntryId[]
  current: EntryId
  forward: EntryId[]
}

/** Forward history discarded when a new page was visited from the middle of a history. */
export interface ArchivedBranch {
  id: BranchId
  tabId: TabId
  /** The entry that was current when the branch was discarded; parent of entryIds[0]. */
  forkEntryId: EntryId
  /** The newly visited entry that replaced this branch; also a child of forkEntryId. */
  replacedByEntryId: EntryId
  /** Discarded entries ordered from the fork outward (nearest first). */
  entryIds: EntryId[]
}
