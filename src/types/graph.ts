import type { TabId } from './browser'
import type { BranchId, EntryId, NavigationEntry } from './history'

/** Read-only copy of a navigation entry returned by the query API. */
export type EntryInfo = Readonly<NavigationEntry>

/** Read-only copy of an archived branch, plus its tip (last entry). */
export interface BranchInfo {
  readonly id: BranchId
  readonly tabId: TabId
  readonly forkEntryId: EntryId
  readonly replacedByEntryId: EntryId
  /** Ordered from the fork outward. */
  readonly entryIds: readonly EntryId[]
  readonly tipEntryId: EntryId
}

/** A tab's active path, root first, including forward entries. */
export interface ActivePath {
  readonly tabId: TabId
  readonly entries: readonly EntryInfo[]
  /** Index of the current entry in `entries`. */
  readonly currentIndex: number
}

/**
 * Where a node sits relative to the tab's active path:
 * 'back' / 'forward' = on the active path before / after the current entry,
 * 'current' = the current entry, 'archived' = in an archived branch.
 */
export type NodeStatus = 'back' | 'current' | 'forward' | 'archived'

export interface GraphNode {
  readonly id: EntryId
  readonly url: string
  readonly tabId: TabId
  readonly parentId: EntryId | null
  readonly status: NodeStatus
  /** The archived branch containing this entry, or null if it is on the active path. */
  readonly branchId: BranchId | null
  /** Distance from the tab root (root = 0). */
  readonly depth: number
}

/** Deterministic edge ID: `<parent entry ID>-><child entry ID>`. */
export type EdgeId = `${EntryId}->${EntryId}`

export interface GraphEdge {
  readonly id: EdgeId
  readonly from: EntryId
  readonly to: EntryId
}

/** A tab's navigation tree: one node per entry, one edge per parent link. */
export interface NavigationGraph {
  readonly tabId: TabId
  readonly rootId: EntryId
  readonly currentId: EntryId
  /** Ordered by entry ID number (creation order). */
  readonly nodes: readonly GraphNode[]
  /** Ordered by child entry ID number. */
  readonly edges: readonly GraphEdge[]
}
