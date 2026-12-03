/**
 * Branch archive: forward history discarded by a new visit is preserved
 * here instead of being deleted. Restoring branches is a later phase.
 */
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { ArchivedBranch, EntryId } from '../types/history'
import { formatBranchId } from '../utils/helpers'
import { entryAncestry } from './history'
import { hashMapDelete } from './hashMap'
import { stackDrain } from './stack'

/**
 * Empties the tab's forward stack into a new archived branch. The fork is
 * the tab's current entry, which must not have changed yet. O(F) for F
 * forward entries.
 */
export function archiveForwardBranch(
  state: BrowserState,
  tab: TabNode,
  replacedByEntryId: EntryId,
): ArchivedBranch {
  const branch: ArchivedBranch = {
    id: formatBranchId(state.counters.nextBranchId++),
    tabId: tab.id,
    forkEntryId: tab.history.current,
    replacedByEntryId,
    // Popping the forward stack yields the nearest entry first.
    entryIds: stackDrain(tab.history.forward),
  }
  state.archive.push(branch)
  return branch
}

/** Removes a closed tab's branches and their entries. O(B + A) for B branches, A archived entries of the tab. */
export function discardBranchesOfTab(state: BrowserState, tabId: TabId): void {
  for (const branch of state.archive) {
    if (branch.tabId === tabId) for (const id of branch.entryIds) hashMapDelete(state.entries, id)
  }
  state.archive = state.archive.filter((branch) => branch.tabId !== tabId)
}

/**
 * Makes `branch` (an archived branch of `tab`) the tab's active path, in place.
 *
 * Every entry of a tab belongs to exactly one chain: the active path (root
 * to leaf, including forward entries) or an archived segment hanging off a
 * fork entry. The new active path P is the ancestry of the branch's tip.
 * Because P contains every ancestor of its entries, the part of any old
 * chain that lies on P is a prefix of that chain. So each old chain is
 * re-split at its first entry not on P:
 *
 * - archived segment entirely on P (always true of `branch` itself): consumed;
 * - archived segment partly on P: keeps its ID and tip, loses the prefix,
 *   and is re-forked at the last prefix entry;
 * - archived segment not on P: unchanged;
 * - old active path: its suffix off P (if any) is archived under a new
 *   branch ID, forked where it leaves P.
 *
 * No entry is created, deleted or renumbered. A re-forked or new segment's
 * replacedByEntryId is the entry that follows its fork on P. Back becomes
 * P without the tip, current becomes the tip and forward becomes empty.
 *
 * O(D + L + A_t + B) for depth D of the tip, L live entries, A_t archived
 * entries of the tab and B branches in the archive.
 */
export function restoreBranch(state: BrowserState, tab: TabNode, branch: ArchivedBranch): void {
  const tip = branch.entryIds[branch.entryIds.length - 1]
  if (tip === undefined) throw new Error(`branch ${branch.id} is empty`)
  const path = entryAncestry(state.entries, tip)
  if (path === null) throw new Error(`tip ${tip} of branch ${branch.id} does not exist`)

  const position = new Map<EntryId, number>(path.map((id, index) => [id, index]))
  const isOffPath = (id: EntryId): boolean => !position.has(id)
  const successorOnPath = (fork: EntryId): EntryId => {
    const next = path[(position.get(fork) ?? Number.NaN) + 1]
    if (next === undefined) throw new Error(`fork ${fork} has no successor on the restored path`)
    return next
  }

  const archive: ArchivedBranch[] = []
  for (const segment of state.archive) {
    const cut = segment.tabId === tab.id ? segment.entryIds.findIndex(isOffPath) : 0
    if (cut === 0) archive.push(segment)
    else if (cut > 0) {
      const forkEntryId = segment.entryIds[cut - 1]!
      archive.push({
        id: segment.id,
        tabId: segment.tabId,
        forkEntryId,
        replacedByEntryId: successorOnPath(forkEntryId),
        entryIds: segment.entryIds.slice(cut),
      })
    }
    // cut === -1: the whole segment is now part of the active path.
  }

  const { back, current, forward } = tab.history
  const oldPath = [...back, current, ...[...forward].reverse()]
  const cut = oldPath.findIndex(isOffPath)
  if (cut > 0) {
    const forkEntryId = oldPath[cut - 1]!
    archive.push({
      id: formatBranchId(state.counters.nextBranchId++),
      tabId: tab.id,
      forkEntryId,
      replacedByEntryId: successorOnPath(forkEntryId),
      entryIds: oldPath.slice(cut),
    })
  } else if (cut === 0) {
    throw new Error(`root ${oldPath[0]} of tab ${tab.id} is not on the restored path`)
  }

  state.archive = archive
  tab.history.back = path.slice(0, -1)
  tab.history.current = tip
  tab.history.forward = []
}
