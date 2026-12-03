/**
 * Circular doubly linked list of tabs. Nodes live in the tab hash map and
 * link to each other by ID, which keeps the structure plain data. Every
 * function here mutates the map it is given and must only be called on a
 * candidate (cloned) state.
 */
import type { TabId, TabNode } from '../types/browser'
import { type HashMap, hashMapDelete, hashMapGet, hashMapSet } from './hashMap'

export function getTab(tabs: HashMap<TabNode>, id: TabId): TabNode {
  const node = hashMapGet(tabs, id)
  if (!node) throw new Error(`tab ${id} is not in the tab map`)
  return node
}

/** Inserts `node` immediately before `headId`, i.e. at the end of the ring. O(1). */
export function ringAppend(tabs: HashMap<TabNode>, headId: TabId, node: TabNode): void {
  const head = getTab(tabs, headId)
  const tail = getTab(tabs, head.prevId)
  node.prevId = tail.id
  node.nextId = head.id
  hashMapSet(tabs, node.id, node)
  tail.nextId = node.id
  head.prevId = node.id
}

/** Unlinks and deletes a node. The caller must keep at least one node and fix the head. O(1). */
export function ringRemove(tabs: HashMap<TabNode>, id: TabId): TabNode {
  const node = getTab(tabs, id)
  if (node.nextId === id) throw new Error('cannot remove the only node of the ring')
  getTab(tabs, node.prevId).nextId = node.nextId
  getTab(tabs, node.nextId).prevId = node.prevId
  hashMapDelete(tabs, id)
  return node
}
