import { describe, expect, it } from 'vitest'
import { NavigationEngine, cloneState, createInitialState } from '../engine/engine'
import { hashMapDelete, hashMapGet, hashMapSet } from '../engine/hashMap'
import { validateState, validateTransition } from '../engine/validator'
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { EntryId } from '../types/history'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'

/**
 * Valid fixture: tab-1 [blank, A] current B forward [] with one archived
 * branch, tab-2 [A] current B, tab-3 on the new-tab page (active).
 */
function fixture(): BrowserState {
  const engine = new NavigationEngine()
  for (const command of [
    { type: 'VISIT', url: A },
    { type: 'VISIT', url: C },
    { type: 'BACK' },
    { type: 'VISIT', url: B },
    { type: 'OPEN_TAB', url: A },
    { type: 'VISIT', url: B },
    { type: 'OPEN_TAB' },
  ]) {
    const event = engine.dispatch(command)
    if (event.outcome !== 'applied') throw new Error(`fixture command failed: ${event.reason}`)
  }
  return cloneState(engine.state)
}

function tab(state: BrowserState, id: TabId): TabNode {
  const node = hashMapGet(state.tabs, id)
  if (!node) throw new Error(`missing ${id}`)
  return node
}

function codes(state: BrowserState): string[] {
  const violations = validateState(state)
  expect(violations.every((v) => v.kind === 'structural')).toBe(true)
  return violations.map((v) => v.code)
}

describe('validateState: valid states', () => {
  it('accepts the fixture', () => {
    expect(validateState(fixture())).toEqual([])
  })
})

describe('validateState: tabs and the circular list', () => {
  it('detects a missing active tab', () => {
    const state = fixture()
    state.activeTabId = 'tab-9'
    expect(codes(state)).toContain('ACTIVE_TAB_MISSING')
  })

  it('detects a missing head tab', () => {
    const state = fixture()
    state.headTabId = 'tab-9'
    expect(codes(state)).toContain('HEAD_TAB_MISSING')
  })

  it('detects a tab stored under another tab ID (duplicate tab ID)', () => {
    const state = fixture()
    const copy = structuredClone(tab(state, 'tab-1'))
    hashMapDelete(state.tabs, 'tab-2')
    hashMapSet(state.tabs, 'tab-2', copy)
    expect(codes(state)).toContain('TAB_KEY_MISMATCH')
  })

  it('detects a dangling next link', () => {
    const state = fixture()
    tab(state, 'tab-1').nextId = 'tab-9'
    expect(codes(state)).toContain('BROKEN_TAB_LINK')
  })

  it('detects a non-reciprocal link', () => {
    const state = fixture()
    tab(state, 'tab-1').nextId = 'tab-3'
    expect(codes(state)).toContain('NON_RECIPROCAL_TAB_LINK')
  })

  it('detects a ring split into two reciprocal cycles', () => {
    const state = fixture()
    // tab-1 <-> tab-1 and tab-2 <-> tab-3: every link is reciprocal,
    // but traversal from the head never reaches tab-2 or tab-3.
    Object.assign(tab(state, 'tab-1'), { prevId: 'tab-1', nextId: 'tab-1' })
    Object.assign(tab(state, 'tab-2'), { prevId: 'tab-3', nextId: 'tab-3' })
    Object.assign(tab(state, 'tab-3'), { prevId: 'tab-2', nextId: 'tab-2' })
    const found = codes(state)
    expect(found).not.toContain('NON_RECIPROCAL_TAB_LINK')
    expect(found).toContain('RING_TRAVERSAL_MISMATCH')
  })

  it('detects a self-referencing link inside a multi-tab ring', () => {
    const state = fixture()
    Object.assign(tab(state, 'tab-2'), { prevId: 'tab-2', nextId: 'tab-2' })
    const found = codes(state)
    expect(found).toContain('NON_RECIPROCAL_TAB_LINK')
    expect(found).toContain('RING_TRAVERSAL_MISMATCH')
  })

  it('detects a tab node missing from the map while still linked', () => {
    const state = fixture()
    hashMapDelete(state.tabs, 'tab-2')
    expect(codes(state)).toContain('BROKEN_TAB_LINK')
  })

  it('detects a tab ID at or above the tab counter', () => {
    const state = fixture()
    state.counters.nextTabId = 3
    expect(codes(state)).toContain('ID_NOT_BELOW_COUNTER')
  })

  it('detects an invalid counter', () => {
    const state = fixture()
    state.counters.nextEntryId = 1.5
    expect(codes(state)).toContain('INVALID_COUNTER')
  })

  it('detects a corrupted hash map', () => {
    const state = fixture()
    state.tabs.size = 99
    expect(codes(state)).toContain('HASH_MAP_CORRUPT')
  })
})

describe('validateState: entries and histories', () => {
  it('detects a history entry shared between tabs', () => {
    const state = fixture()
    const shared = tab(state, 'tab-1').history.current
    tab(state, 'tab-2').history.back.push(shared)
    const found = codes(state)
    expect(found).toContain('DUPLICATE_ENTRY_REFERENCE')
    expect(found).toContain('ENTRY_TAB_MISMATCH')
  })

  it('detects a reference to a missing entry', () => {
    const state = fixture()
    tab(state, 'tab-3').history.current = 'entry-99'
    expect(codes(state)).toContain('ENTRY_MISSING')
  })

  it('detects an orphaned entry', () => {
    const state = fixture()
    hashMapSet(state.entries, 'entry-50', { id: 'entry-50', tabId: 'tab-1', url: A, parentId: null })
    state.counters.nextEntryId = 51
    expect(codes(state)).toContain('ORPHAN_ENTRY')
  })

  it('detects a broken parent relationship in the live history', () => {
    const state = fixture()
    const { current } = tab(state, 'tab-1').history
    hashMapGet(state.entries, current)!.parentId = null
    expect(codes(state)).toContain('INVALID_PARENT')
  })

  it('detects a first entry that claims a parent', () => {
    const state = fixture()
    const { current } = tab(state, 'tab-3').history
    hashMapGet(state.entries, current)!.parentId = 'entry-1'
    expect(codes(state)).toContain('INVALID_PARENT')
  })

  it('detects an invalid stored URL', () => {
    const state = fixture()
    hashMapGet(state.entries, 'entry-1')!.url = ' '
    expect(codes(state)).toContain('INVALID_ENTRY_URL')
  })
})

describe('validateState: branch archive', () => {
  it('detects a branch whose fork entry is missing', () => {
    const state = fixture()
    state.archive[0]!.forkEntryId = 'entry-99'
    expect(codes(state)).toContain('INVALID_BRANCH')
  })

  it('detects a branch that belongs to a closed tab', () => {
    const state = fixture()
    state.archive[0]!.tabId = 'tab-9'
    expect(codes(state)).toContain('INVALID_BRANCH')
  })

  it('detects a branch whose replacement entry is not a sibling', () => {
    const state = fixture()
    state.archive[0]!.replacedByEntryId = tab(state, 'tab-3').history.current
    expect(codes(state)).toContain('INVALID_BRANCH')
  })

  it('detects an archived entry with a broken parent chain', () => {
    const state = fixture()
    const archived = state.archive[0]!.entryIds[0]! as EntryId
    hashMapGet(state.entries, archived)!.parentId = null
    expect(codes(state)).toContain('INVALID_PARENT')
  })

  it('detects an entry that is both archived and live', () => {
    const state = fixture()
    tab(state, 'tab-1').history.forward.push(state.archive[0]!.entryIds[0]!)
    expect(codes(state)).toContain('DUPLICATE_ENTRY_REFERENCE')
  })
})

describe('validateState: malformed input', () => {
  it('reports malformed data instead of throwing', () => {
    const state = fixture()
    ;(tab(state, 'tab-2') as unknown as { history: unknown }).history = null
    expect(() => validateState(state)).not.toThrow()
    expect(validateState(state).length).toBeGreaterThan(0)
  })
})

describe('validateTransition', () => {
  /** Engine at the fixture, plus a forward entry in tab-3. */
  function setup(): NavigationEngine {
    const engine = new NavigationEngine(fixture())
    engine.dispatch({ type: 'VISIT', url: A })
    engine.dispatch({ type: 'BACK' })
    return engine
  }

  it('accepts a correct transition', () => {
    const engine = setup()
    const before = engine.state
    engine.dispatch({ type: 'VISIT', url: B })
    expect(validateTransition(before, engine.state, { type: 'VISIT', url: B })).toEqual([])
  })

  it('detects a VISIT that changed an unrelated tab', () => {
    const engine = setup()
    const before = engine.state
    for (const command of [
      { type: 'SWITCH_TAB', tabId: 'tab-2' },
      { type: 'BACK' },
      { type: 'SWITCH_TAB', tabId: 'tab-3' },
      { type: 'VISIT', url: B },
    ]) engine.dispatch(command)
    expect(validateState(engine.state)).toEqual([])
    const found = validateTransition(before, engine.state, { type: 'VISIT', url: B })
    expect(found.map((v) => v.code)).toContain('UNRELATED_TAB_CHANGED')
    expect(found.every((v) => v.kind === 'transition')).toBe(true)
  })

  it('detects forward history that was dropped instead of archived', () => {
    const engine = setup()
    const before = engine.state
    engine.dispatch({ type: 'VISIT', url: B })
    const after = cloneState(engine.state)
    const branch = after.archive.pop()!
    for (const id of branch.entryIds) hashMapDelete(after.entries, id)
    after.counters.nextBranchId--
    expect(validateState(after)).toEqual([])
    const found = validateTransition(before, after, { type: 'VISIT', url: B })
    expect(found.map((v) => v.code)).toContain('ARCHIVE_INCORRECT')
  })

  it('detects NEXT_TAB moving to the wrong tab', () => {
    const engine = setup()
    const before = engine.state
    engine.dispatch({ type: 'PREVIOUS_TAB' })
    const found = validateTransition(before, engine.state, { type: 'NEXT_TAB' })
    expect(found.map((v) => v.code)).toContain('ACTIVE_TAB_INCORRECT')
  })

  it('detects CLOSE_TAB closing a different tab', () => {
    const engine = setup()
    const before = engine.state
    engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-1' })
    const found = validateTransition(before, engine.state, { type: 'CLOSE_TAB', tabId: 'tab-2' })
    expect(found.map((v) => v.code)).toContain('TAB_RING_CHANGED')
  })

  it('detects BACK applied with the wrong history result', () => {
    const engine = setup()
    const before = engine.state
    engine.dispatch({ type: 'FORWARD' })
    const found = validateTransition(before, engine.state, { type: 'BACK' })
    expect(found.map((v) => v.code)).toContain('HISTORY_INCORRECT')
  })
})

describe('validateState: navigation ancestry', () => {
  /**
   * Entries 2 and 3 are each other's parent. Every chain, fork, sibling and
   * reference-count check passes locally; only an ancestry walk finds the cycle.
   */
  function cyclicState(): BrowserState {
    const state = cloneState(createInitialState())
    const entry = (n: number, parent: number) => ({
      id: `entry-${n}` as EntryId, tabId: 'tab-1' as const, url: A, parentId: `entry-${parent}` as EntryId,
    })
    for (const [n, parent] of [[2, 3], [3, 2], [4, 3], [5, 2]] as const) hashMapSet(state.entries, `entry-${n}`, entry(n, parent))
    const branchOf = (n: number, fork: number, entryNumber: number, replacedBy: number) => ({
      id: `branch-${n}` as const, tabId: 'tab-1' as const, forkEntryId: `entry-${fork}` as EntryId,
      replacedByEntryId: `entry-${replacedBy}` as EntryId, entryIds: [`entry-${entryNumber}` as EntryId],
    })
    state.archive = [branchOf(1, 3, 2, 4), branchOf(2, 2, 3, 5), branchOf(3, 3, 4, 2), branchOf(4, 2, 5, 3)]
    state.counters = { nextTabId: 2, nextEntryId: 6, nextBranchId: 5 }
    return state
  }

  it('detects a parent cycle hidden among archived branches', () => {
    expect(codes(cyclicState())).toContain('NAVIGATION_CYCLE')
  })
})

describe('validateTransition: RESTORE_BRANCH', () => {
  /** tab-1: live blank -> A -> D, with sibling branches branch-1 [B] and branch-2 [C], all forked at A. */
  function siblings(): NavigationEngine {
    const engine = new NavigationEngine()
    for (const command of [
      { type: 'VISIT', url: A }, { type: 'VISIT', url: B }, { type: 'BACK' },
      { type: 'VISIT', url: C }, { type: 'BACK' }, { type: 'VISIT', url: 'https://d.test/' },
    ]) engine.dispatch(command)
    return engine
  }

  it('accepts a correct restoration', () => {
    const engine = siblings()
    const before = engine.state
    engine.dispatch({ type: 'RESTORE_BRANCH', branchId: 'branch-1' })
    expect(validateTransition(before, engine.state, { type: 'RESTORE_BRANCH', branchId: 'branch-1' })).toEqual([])
  })

  it('detects that a different branch was restored', () => {
    const engine = siblings()
    const before = engine.state
    engine.dispatch({ type: 'RESTORE_BRANCH', branchId: 'branch-2' })
    expect(validateState(engine.state)).toEqual([])
    const found = validateTransition(before, engine.state, { type: 'RESTORE_BRANCH', branchId: 'branch-1' })
    expect(found.map((v) => v.code)).toContain('HISTORY_INCORRECT')
    expect(found.map((v) => v.code)).toContain('ARCHIVE_INCORRECT')
  })

  it('detects a restoration that dropped the displaced page instead of archiving it', () => {
    const engine = new NavigationEngine()
    for (const command of [{ type: 'VISIT', url: A }, { type: 'VISIT', url: B }, { type: 'BACK' }, { type: 'VISIT', url: C }]) {
      engine.dispatch(command)
    }
    const before = engine.state
    engine.dispatch({ type: 'RESTORE_BRANCH', branchId: 'branch-1' })
    const after = cloneState(engine.state)
    const displaced = after.archive.pop()!
    for (const id of displaced.entryIds) hashMapDelete(after.entries, id)
    after.counters.nextBranchId--
    expect(validateState(after)).toEqual([])
    const found = validateTransition(before, after, { type: 'RESTORE_BRANCH', branchId: 'branch-1' })
    expect(found.map((v) => v.code)).toEqual(expect.arrayContaining(['ENTRIES_INCORRECT', 'ARCHIVE_INCORRECT', 'COUNTERS_INCORRECT']))
  })
})
