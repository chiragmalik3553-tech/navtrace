import { describe, expect, it } from 'vitest'
import { NavigationEngine } from '../engine/engine'
import {
  getActivePath,
  getAncestry,
  getBranch,
  getBranchEntries,
  getBranchForkEntry,
  getNavigationGraph,
  getTabBranches,
} from '../engine/queries'
import type { GraphNode } from '../types/graph'
import { NEW_TAB_URL } from '../utils/constants'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const D = 'https://d.test/'
const E = 'https://e.test/'

/**
 * tab-1 entries: 1 blank, 2 A, 3 B, 4 C, 5 D, 6 E.
 * Live path 1 -> 2 -> 6 (current); branch-1: fork 3, [4]; branch-2: fork 2, [3, 5].
 */
function nested(): NavigationEngine {
  const engine = new NavigationEngine()
  for (const command of [
    { type: 'VISIT', url: A }, { type: 'VISIT', url: B }, { type: 'VISIT', url: C }, { type: 'BACK' },
    { type: 'VISIT', url: D }, { type: 'BACK' }, { type: 'BACK' }, { type: 'VISIT', url: E },
  ]) engine.dispatch(command)
  return engine
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

describe('branch queries', () => {
  it('lists a tab’s archived branches in archive order with their tips', () => {
    const branches = getTabBranches(nested().state, 'tab-1')!
    expect(branches.map((b) => [b.id, b.forkEntryId, b.entryIds, b.tipEntryId])).toEqual([
      ['branch-1', 'entry-3', ['entry-4'], 'entry-4'],
      ['branch-2', 'entry-2', ['entry-3', 'entry-5'], 'entry-5'],
    ])
  })

  it('returns an empty list for a tab without branches and null for an unknown tab', () => {
    const engine = nested()
    engine.dispatch({ type: 'OPEN_TAB' })
    expect(getTabBranches(engine.state, 'tab-2')).toEqual([])
    expect(getTabBranches(engine.state, 'tab-9')).toBeNull()
  })

  it('returns one branch, its fork entry and its ordered entries', () => {
    const { state } = nested()
    expect(getBranch(state, 'branch-2')).toMatchObject({ id: 'branch-2', tabId: 'tab-1', replacedByEntryId: 'entry-6' })
    expect(getBranchForkEntry(state, 'branch-1')).toEqual({ id: 'entry-3', tabId: 'tab-1', url: B, parentId: 'entry-2' })
    expect(getBranchEntries(state, 'branch-2')!.map((e) => e.url)).toEqual([B, D])
    expect(getBranch(state, 'branch-7')).toBeNull()
    expect(getBranchForkEntry(state, 'branch-7')).toBeNull()
    expect(getBranchEntries(state, 'branch-7')).toBeNull()
  })
})

describe('path queries', () => {
  it('returns the active path root-to-leaf with the current position', () => {
    const engine = nested()
    engine.dispatch({ type: 'BACK' })
    const path = getActivePath(engine.state)!
    expect(path.tabId).toBe('tab-1')
    expect(path.entries.map((e) => e.url)).toEqual([NEW_TAB_URL, A, E])
    expect(path.currentIndex).toBe(1)
    expect(getActivePath(engine.state, 'tab-9')).toBeNull()
  })

  it('returns the ancestry of an archived entry from the root', () => {
    const { state } = nested()
    expect(getAncestry(state, 'entry-4')!.map((e) => e.id)).toEqual(['entry-1', 'entry-2', 'entry-3', 'entry-4'])
    expect(getAncestry(state, 'entry-1')!.map((e) => e.id)).toEqual(['entry-1'])
    expect(getAncestry(state, 'entry-99')).toBeNull()
  })
})

describe('navigation graph', () => {
  it('represents the tab’s entry tree with statuses, depths and parent-child edges', () => {
    const graph = getNavigationGraph(nested().state, 'tab-1')!
    expect(graph.rootId).toBe('entry-1')
    expect(graph.currentId).toBe('entry-6')
    expect(graph.nodes.map((n) => [n.id, n.url, n.parentId, n.status, n.branchId, n.depth])).toEqual([
      ['entry-1', NEW_TAB_URL, null, 'back', null, 0],
      ['entry-2', A, 'entry-1', 'back', null, 1],
      ['entry-3', B, 'entry-2', 'archived', 'branch-2', 2],
      ['entry-4', C, 'entry-3', 'archived', 'branch-1', 3],
      ['entry-5', D, 'entry-3', 'archived', 'branch-2', 3],
      ['entry-6', E, 'entry-2', 'current', null, 2],
    ])
    expect(graph.edges).toEqual([
      { id: 'entry-1->entry-2', from: 'entry-1', to: 'entry-2' },
      { id: 'entry-2->entry-3', from: 'entry-2', to: 'entry-3' },
      { id: 'entry-3->entry-4', from: 'entry-3', to: 'entry-4' },
      { id: 'entry-3->entry-5', from: 'entry-3', to: 'entry-5' },
      { id: 'entry-2->entry-6', from: 'entry-2', to: 'entry-6' },
    ])
  })

  it('marks forward entries and keeps repeated URLs as separate nodes', () => {
    const engine = new NavigationEngine()
    for (const url of [A, B, A]) engine.dispatch({ type: 'VISIT', url })
    engine.dispatch({ type: 'BACK' })
    const graph = getNavigationGraph(engine.state)!
    expect(graph.nodes.map((n) => [n.url, n.status])).toEqual([
      [NEW_TAB_URL, 'back'], [A, 'back'], [B, 'current'], [A, 'forward'],
    ])
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(4)
  })

  it('contains only the requested tab and returns null for an unknown tab', () => {
    const engine = nested()
    engine.dispatch({ type: 'OPEN_TAB', url: A })
    const graph = getNavigationGraph(engine.state, 'tab-2')!
    expect(graph.nodes.map((n) => n.id)).toEqual(['entry-7'])
    expect(graph.edges).toEqual([])
    expect(getNavigationGraph(engine.state, 'tab-9')).toBeNull()
  })

  it('reflects a restoration without changing node identities', () => {
    const engine = nested()
    const before = getNavigationGraph(engine.state)!
    engine.dispatch({ type: 'RESTORE_BRANCH', branchId: 'branch-1' })
    const after = getNavigationGraph(engine.state)!
    expect(after.nodes.map((n) => n.id)).toEqual(before.nodes.map((n) => n.id))
    expect(after.edges).toEqual(before.edges)
    expect(after.currentId).toBe('entry-4')
    expect(after.nodes.find((n) => n.id === 'entry-6')!.status).toBe('archived')
  })
})

describe('query results are detached and immutable', () => {
  it('returns deep-frozen copies that share no objects with the state', () => {
    const { state } = nested()
    const results = [
      getTabBranches(state, 'tab-1'), getBranch(state, 'branch-2'), getBranchForkEntry(state, 'branch-1'),
      getBranchEntries(state, 'branch-2'), getActivePath(state), getAncestry(state, 'entry-5'), getNavigationGraph(state),
    ]
    for (const result of results) expect(isDeepFrozen(result)).toBe(true)
    expect(getBranch(state, 'branch-2')!.entryIds).not.toBe(state.archive[1]!.entryIds)
    const graph = getNavigationGraph(state)!
    expect(() => { (graph.nodes as GraphNode[]).pop() }).toThrow(TypeError)
  })

  it('works on unfrozen states without freezing them', () => {
    const state = structuredClone(nested().state)
    getNavigationGraph(state)
    getTabBranches(state, 'tab-1')
    expect(Object.isFrozen(state.archive[0])).toBe(false)
  })
})
