/**
 * Test-only projections of engine state into simple arrays. They read the
 * raw data directly so that assertions do not depend on engine helpers.
 */
import { hashMapGet } from '../../engine/hashMap'
import type { BrowserState, TabId } from '../../types/browser'
import type { EntryId } from '../../types/history'

export function urlOf(state: BrowserState, id: EntryId): string {
  const entry = hashMapGet(state.entries, id)
  if (!entry) throw new Error(`missing entry ${id}`)
  return entry.url
}

/** Tab IDs in ring order starting at the head. */
export function tabOrder(state: BrowserState): TabId[] {
  const order: TabId[] = []
  let id = state.headTabId
  for (let i = 0; i < state.tabs.size; i++) {
    order.push(id)
    const node = hashMapGet(state.tabs, id)
    if (!node) throw new Error(`missing tab ${id}`)
    id = node.nextId
  }
  return order
}

export interface TabView {
  back: string[]
  current: string
  forward: string[]
}

/** URLs of a tab's history; `forward` is listed nearest-first. */
export function tabView(state: BrowserState, tabId: TabId = state.activeTabId): TabView {
  const node = hashMapGet(state.tabs, tabId)
  if (!node) throw new Error(`missing tab ${tabId}`)
  return {
    back: node.history.back.map((id) => urlOf(state, id)),
    current: urlOf(state, node.history.current),
    forward: [...node.history.forward].reverse().map((id) => urlOf(state, id)),
  }
}

/** URLs of each archived branch of a tab, in archive order. */
export function archivedUrls(state: BrowserState, tabId: TabId = state.activeTabId): string[][] {
  return state.archive
    .filter((branch) => branch.tabId === tabId)
    .map((branch) => branch.entryIds.map((id) => urlOf(state, id)))
}
