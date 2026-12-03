import { describe, expect, it } from 'vitest'
import { NavigationEngine, applyCommand } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { validateState } from '../engine/validator'
import type { BrowserState } from '../types/browser'
import type { ArchivedBranch } from '../types/history'
import { NEW_TAB_URL } from '../utils/constants'
import { archivedUrls, tabView } from './support/view'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const D = 'https://d.test/'
const E = 'https://e.test/'
const X = 'https://x.test/'
const Y = 'https://y.test/'

function engineFrom(commands: unknown[]): NavigationEngine {
  const engine = new NavigationEngine()
  for (const command of commands) {
    const event = engine.dispatch(command)
    if (event.outcome === 'rejected') throw new Error(`setup command rejected: ${event.reason}`)
  }
  return engine
}

const visit = (url: string) => ({ type: 'VISIT', url })
const BACK = { type: 'BACK' }
const FORWARD = { type: 'FORWARD' }
const restore = (branchId: unknown) => ({ type: 'RESTORE_BRANCH', branchId })

function branch(state: BrowserState, id: string): ArchivedBranch {
  const found = state.archive.find((b) => b.id === id)
  if (!found) throw new Error(`no ${id}`)
  return found
}

function url(state: BrowserState, entryId: string): string {
  return hashMapGet(state.entries, entryId)!.url
}

/** Everything that identifies the entries of a state: id -> [url, parent]. */
function entrySignature(state: BrowserState): string[] {
  return state.entries.buckets
    .flat()
    .map(({ value: e }) => `${e.id}:${e.url}:${e.parentId}`)
    .sort()
}

describe('RESTORE_BRANCH: simple restoration', () => {
  it('restores a single-entry branch and archives the displaced page', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C)]) // branch-1: fork A, [B]
    const entries = entrySignature(engine.state)
    const bEntry = branch(engine.state, 'branch-1').entryIds[0]

    const event = engine.dispatch(restore('branch-1'))
    expect(event.outcome).toBe('applied')
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: B, forward: [] })
    expect(hashMapGet(engine.state.tabs, 'tab-1')!.history.current).toBe(bEntry)
    expect(engine.state.archive.map((b) => b.id)).toEqual(['branch-2'])
    const displaced = branch(engine.state, 'branch-2')
    expect(displaced.entryIds.map((id) => url(engine.state, id))).toEqual([C])
    expect(url(engine.state, displaced.forkEntryId)).toBe(A)
    expect(displaced.replacedByEntryId).toBe(bEntry)
    expect(entrySignature(engine.state)).toEqual(entries)
    expect(engine.state.counters.nextEntryId).toBe(5)
  })

  it('restores a multi-entry branch with its full ancestry as the back stack', () => {
    const engine = engineFrom([visit(A), visit(B), visit(C), visit(D), BACK, BACK, BACK, visit(E)])
    engine.dispatch(restore('branch-1'))
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A, B, C], current: D, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[E]])
  })

  it('keeps Back and Forward working normally after a restoration', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C), restore('branch-1')])
    engine.dispatch(BACK)
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL], current: A, forward: [B] })
    engine.dispatch(FORWARD)
    expect(tabView(engine.state).current).toBe(B)
    engine.dispatch(BACK)
    engine.dispatch(visit(D)) // normal forward invalidation still archives B
    expect(archivedUrls(engine.state)).toEqual([[C], [B]])
  })
})

describe('RESTORE_BRANCH: switching and siblings', () => {
  it('switches back and forth between two sibling branches without creating entries', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C)])
    const entries = entrySignature(engine.state)
    engine.dispatch(restore('branch-1')) // live B, archive branch-2 [C]
    engine.dispatch(restore('branch-2')) // live C, archive branch-3 [B]
    engine.dispatch(restore('branch-3')) // live B, archive branch-4 [C]
    expect(tabView(engine.state).current).toBe(B)
    expect(engine.state.archive.map((b) => b.id)).toEqual(['branch-4'])
    expect(archivedUrls(engine.state)).toEqual([[C]])
    expect(entrySignature(engine.state)).toEqual(entries)
    expect(engine.state.counters.nextBranchId).toBe(5)
    expect(validateState(engine.state)).toEqual([])
  })

  it('restores one of several branches forked from the same entry, leaving the others intact', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C), BACK, visit(D)])
    // branch-1 [B], branch-2 [C], live A -> D; all forked at A
    const untouched = structuredClone(branch(engine.state, 'branch-2'))
    engine.dispatch(restore('branch-1'))
    expect(tabView(engine.state).current).toBe(B)
    expect(branch(engine.state, 'branch-2')).toEqual(untouched)
    expect(archivedUrls(engine.state)).toEqual([[C], [D]])

    engine.dispatch(restore('branch-2'))
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: C, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[D], [B]])
    expect(engine.state.archive.map((b) => b.id)).toEqual(['branch-3', 'branch-4'])
  })
})

describe('RESTORE_BRANCH: nested and partial restoration', () => {
  /**
   * A, B, C; back; D   -> branch-1: fork B, [C]
   * back, back; E      -> branch-2: fork A, [B, D]  (branch-1's fork B is now archived)
   */
  const nested = [visit(A), visit(B), visit(C), BACK, visit(D), BACK, BACK, visit(E)]

  it('restores a branch whose fork lies inside another archived branch', () => {
    const engine = engineFrom(nested)
    const before = engine.state
    const forkB = branch(before, 'branch-1').forkEntryId
    expect(branch(before, 'branch-2').entryIds).toContain(forkB)

    engine.dispatch(restore('branch-1'))
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A, B], current: C, forward: [] })
    expect(hashMapGet(engine.state.tabs, 'tab-1')!.history.back[2]).toBe(forkB)
  })

  it('consumes only the prefix of a partially restored segment and re-forks its suffix', () => {
    const engine = engineFrom(nested)
    const cEntry = branch(engine.state, 'branch-1').entryIds[0]
    const forkB = branch(engine.state, 'branch-1').forkEntryId
    engine.dispatch(restore('branch-1'))

    // branch-2 keeps its ID and its tip (D) but loses B, which is now on the active path.
    const trimmed = branch(engine.state, 'branch-2')
    expect(trimmed.entryIds.map((id) => url(engine.state, id))).toEqual([D])
    expect(trimmed.forkEntryId).toBe(forkB)
    expect(trimmed.replacedByEntryId).toBe(cEntry)
    // The displaced active page E becomes a new branch forked at A.
    const displaced = branch(engine.state, 'branch-3')
    expect(displaced.entryIds.map((id) => url(engine.state, id))).toEqual([E])
    expect(url(engine.state, displaced.forkEntryId)).toBe(A)
    expect(engine.state.archive.map((b) => b.id)).toEqual(['branch-2', 'branch-3'])
    expect(validateState(engine.state)).toEqual([])
  })

  it('can restore the trimmed suffix branch afterwards', () => {
    const engine = engineFrom([...nested, restore('branch-1'), restore('branch-2')])
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A, B], current: D, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[E], [C]])
  })
})

describe('RESTORE_BRANCH: active path with back and forward entries', () => {
  it('archives the whole displaced suffix, including forward entries, after navigating back', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(X), visit(Y), visit(C), BACK, BACK])
    // live: blank, A, X (current), Y, C (forward); branch-1: fork A, [B]
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: X, forward: [Y, C] })
    engine.dispatch(restore('branch-1'))
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: B, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[X, Y, C]])
  })

  it('restores a branch forked from an entry in the forward part of the active path', () => {
    const engine = engineFrom([visit(A), visit(B), visit(C), BACK, visit(D), BACK, BACK])
    // live: blank, A (current), B, D (forward); branch-1: fork B, [C]
    engine.dispatch(restore('branch-1'))
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A, B], current: C, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[D]])
    expect(url(engine.state, branch(engine.state, 'branch-2').forkEntryId)).toBe(B)
  })

  it('restores branches containing repeated URLs without merging entries', () => {
    const engine = engineFrom([visit(A), visit(B), visit(A), BACK, BACK, visit(C)])
    // branch-1: fork A, [B, A]
    const tip = branch(engine.state, 'branch-1').entryIds[1]!
    engine.dispatch(restore('branch-1'))
    const { history } = hashMapGet(engine.state.tabs, 'tab-1')!
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A, B], current: A, forward: [] })
    expect(history.current).toBe(tip)
    expect(history.current).not.toBe(history.back[1])
  })
})

describe('RESTORE_BRANCH: rejection', () => {
  it.each([['branch-0'], ['branch-x'], [''], [7], [null]])('rejects the malformed branch ID %j', (id) => {
    const engine = engineFrom([visit(A)])
    const before = engine.state
    const event = engine.dispatch(restore(id))
    expect([event.outcome, event.reason]).toEqual(['rejected', 'INVALID_BRANCH_ID'])
    expect(engine.state).toBe(before)
  })

  it('rejects a missing branch ID', () => {
    expect(new NavigationEngine().dispatch({ type: 'RESTORE_BRANCH' }).reason).toBe('INVALID_BRANCH_ID')
  })

  it('rejects an unknown or already consumed branch', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C), restore('branch-1')])
    const before = engine.state
    expect(engine.dispatch(restore('branch-1')).reason).toBe('UNKNOWN_BRANCH')
    expect(engine.dispatch(restore('branch-9')).reason).toBe('UNKNOWN_BRANCH')
    expect(engine.state).toBe(before)
  })

  it('rejects a branch that belongs to another tab', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C), { type: 'OPEN_TAB' }])
    const before = engine.state
    const event = engine.dispatch(restore('branch-1'))
    expect([event.outcome, event.reason]).toEqual(['rejected', 'BRANCH_NOT_IN_ACTIVE_TAB'])
    expect(event.tabs.target).toBe('tab-2')
    expect(engine.state).toBe(before)
  })

  it('rejects branches of a closed tab as unknown', () => {
    const engine = engineFrom([{ type: 'OPEN_TAB' }, visit(A), visit(B), BACK, visit(C), { type: 'CLOSE_TAB' }])
    expect(engine.dispatch(restore('branch-1')).reason).toBe('UNKNOWN_BRANCH')
  })

  it('rejects restoration on a state with corrupted ancestry', () => {
    const engine = engineFrom([visit(A), visit(B), BACK, visit(C)])
    const state = structuredClone(engine.state) as BrowserState
    const tip = branch(state, 'branch-1').entryIds[0]!
    hashMapGet(state.entries, tip)!.parentId = 'entry-99'
    const result = applyCommand(state, restore('branch-1'))
    expect(result.reason).toBe('CORRUPTED_STATE')
    expect(result.state).toBe(state)
  })
})

describe('RESTORE_BRANCH: isolation and determinism', () => {
  it('leaves every other tab and its branches untouched', () => {
    const engine = engineFrom([
      visit(A), visit(B), BACK, visit(C), // tab-1: branch-1
      { type: 'OPEN_TAB', url: D }, visit(E), BACK, visit(X), // tab-2: branch-2
    ])
    const tab1 = tabView(engine.state, 'tab-1')
    const tab1Branches = structuredClone(engine.state.archive.filter((b) => b.tabId === 'tab-1'))
    engine.dispatch(restore('branch-2'))
    expect(tabView(engine.state, 'tab-1')).toEqual(tab1)
    expect(engine.state.archive.filter((b) => b.tabId === 'tab-1')).toEqual(tab1Branches)
    expect(tabView(engine.state, 'tab-2')).toEqual({ back: [D], current: E, forward: [] })
  })

  it('logs restorations deterministically with chained digests', () => {
    const script = [visit(A), visit(B), BACK, visit(C), restore('branch-1'), restore('branch-1'), restore('branch-2')]
    const first = engineFrom(script.slice(0, 5))
    const second = engineFrom(script.slice(0, 5))
    for (const engine of [first, second]) {
      engine.dispatch(script[5])
      engine.dispatch(script[6])
    }
    expect(second.log).toEqual(first.log)
    expect(first.log.map((e) => [e.commandType, e.outcome, e.reason])).toEqual([
      ['VISIT', 'applied', null], ['VISIT', 'applied', null], ['BACK', 'applied', null], ['VISIT', 'applied', null],
      ['RESTORE_BRANCH', 'applied', null], ['RESTORE_BRANCH', 'rejected', 'UNKNOWN_BRANCH'], ['RESTORE_BRANCH', 'applied', null],
    ])
    expect(first.log[4]!.stateDigestAfter).toBe(first.log[5]!.stateDigestBefore)
  })
})
