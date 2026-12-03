/**
 * Read-only query API over a BrowserState. Pure and framework-independent.
 * Every result is a freshly built, deep-frozen copy: it shares no object
 * with the state, and the state is never modified or frozen by a query.
 * Queries assume a structurally valid state (every engine state is); unknown
 * tab, branch or entry IDs return null.
 */
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { ActivePath, BranchInfo, EntryInfo, GraphEdge, GraphNode, NavigationGraph, NodeStatus } from '../types/graph'
import type { ArchivedBranch, BranchId, EntryId, NavigationEntry } from '../types/history'
import { deepFreeze, parseId } from '../utils/helpers'
import { hashMapGet } from './hashMap'
import { entryAncestry } from './history'

function entry(state: BrowserState, id: EntryId): NavigationEntry {
  const found = hashMapGet(state.entries, id)
  if (!found) throw new Error(`entry ${id} does not exist`)
  return found
}

function copyEntry(state: BrowserState, id: EntryId): EntryInfo {
  const { tabId, url, parentId } = entry(state, id)
  return { id, tabId, url, parentId }
}

function copyBranch(branch: ArchivedBranch): BranchInfo {
  return {
    id: branch.id,
    tabId: branch.tabId,
    forkEntryId: branch.forkEntryId,
    replacedByEntryId: branch.replacedByEntryId,
    entryIds: [...branch.entryIds],
    tipEntryId: branch.entryIds[branch.entryIds.length - 1]!,
  }
}

/** O(B) linear scan; branch IDs are few relative to entries. */
function findBranch(state: BrowserState, branchId: BranchId): ArchivedBranch | undefined {
  return state.archive.find((branch) => branch.id === branchId)
}

function linearHistory(tab: TabNode): EntryId[] {
  const { back, current, forward } = tab.history
  return [...back, current, ...[...forward].reverse()]
}

/** The tab's archived branches in archive (creation) order, or null if the tab is not open. O(B + A_t). */
export function getTabBranches(state: BrowserState, tabId: TabId): readonly BranchInfo[] | null {
  if (!hashMapGet(state.tabs, tabId)) return null
  return deepFreeze(state.archive.filter((branch) => branch.tabId === tabId).map(copyBranch))
}

export function getBranch(state: BrowserState, branchId: BranchId): BranchInfo | null {
  const branch = findBranch(state, branchId)
  return branch ? deepFreeze(copyBranch(branch)) : null
}

/** The entry the branch hangs off (its first entry's parent). */
export function getBranchForkEntry(state: BrowserState, branchId: BranchId): EntryInfo | null {
  const branch = findBranch(state, branchId)
  return branch ? deepFreeze(copyEntry(state, branch.forkEntryId)) : null
}

/** The branch's entries, ordered from the fork outward. */
export function getBranchEntries(state: BrowserState, branchId: BranchId): readonly EntryInfo[] | null {
  const branch = findBranch(state, branchId)
  return branch ? deepFreeze(branch.entryIds.map((id) => copyEntry(state, id))) : null
}

/** The tab's active path, root first, including forward entries. O(L). */
export function getActivePath(state: BrowserState, tabId: TabId = state.activeTabId): ActivePath | null {
  const tab = hashMapGet(state.tabs, tabId)
  if (!tab) return null
  return deepFreeze({
    tabId,
    entries: linearHistory(tab).map((id) => copyEntry(state, id)),
    currentIndex: tab.history.back.length,
  })
}

/** Entries from the tab root down to `entryId` (inclusive). O(D). */
export function getAncestry(state: BrowserState, entryId: EntryId): readonly EntryInfo[] | null {
  const ids = entryAncestry(state.entries, entryId)
  return ids ? deepFreeze(ids.map((id) => copyEntry(state, id))) : null
}

/**
 * The tab's complete navigation tree: every live and archived entry as a
 * node, every parent link as an edge. Repeated URLs are separate nodes.
 * O(N log N) for the tab's N entries (sorting; depths are memoized, O(N)),
 * plus O(B) to scan branches.
 */
export function getNavigationGraph(state: BrowserState, tabId: TabId = state.activeTabId): NavigationGraph | null {
  const tab = hashMapGet(state.tabs, tabId)
  if (!tab) return null

  const placement = new Map<EntryId, { status: NodeStatus; branchId: BranchId | null }>()
  const { back, current, forward } = tab.history
  for (const id of back) placement.set(id, { status: 'back', branchId: null })
  placement.set(current, { status: 'current', branchId: null })
  for (const id of forward) placement.set(id, { status: 'forward', branchId: null })
  for (const branch of state.archive) {
    if (branch.tabId !== tabId) continue
    for (const id of branch.entryIds) placement.set(id, { status: 'archived', branchId: branch.id })
  }

  const ids = [...placement.keys()].sort((a, b) => (parseId(a, 'entry') ?? 0) - (parseId(b, 'entry') ?? 0))
  // Memoized: each entry's parent chain is walked only until a known depth.
  const depth = new Map<EntryId, number>()
  const depthOf = (id: EntryId): number => {
    const trail: EntryId[] = []
    let base = -1
    for (let cursor: EntryId | null = id; cursor !== null; cursor = entry(state, cursor).parentId) {
      const known = depth.get(cursor)
      if (known !== undefined) {
        base = known
        break
      }
      if (trail.length > state.entries.size) throw new Error(`ancestry of ${id} contains a cycle`)
      trail.push(cursor)
    }
    for (let i = trail.length - 1; i >= 0; i--) depth.set(trail[i]!, ++base)
    return depth.get(id)!
  }

  const nodes: GraphNode[] = ids.map((id) => {
    const { url, parentId } = entry(state, id)
    const { status, branchId } = placement.get(id)!
    return { id, url, tabId, parentId, status, branchId, depth: depthOf(id) }
  })
  const edges: GraphEdge[] = nodes.flatMap((node) =>
    node.parentId === null ? [] : [{ id: `${node.parentId}->${node.id}` as const, from: node.parentId, to: node.id }],
  )
  return deepFreeze({ tabId, rootId: linearHistory(tab)[0]!, currentId: current, nodes, edges })
}
