/**
 * Branch archive: forward history discarded by a new visit is preserved
 * here instead of being deleted. Restoring branches is a later phase.
 */
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { ArchivedBranch, EntryId } from '../types/history'
import { formatBranchId } from '../utils/helpers'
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
