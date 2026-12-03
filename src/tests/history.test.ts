import { describe, expect, it } from 'vitest'
import { NavigationEngine } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { validateState } from '../engine/validator'
import { NEW_TAB_URL } from '../utils/constants'
import { archivedUrls, tabView } from './support/view'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const D = 'https://d.test/'
const E = 'https://e.test/'

function engineAfter(...urls: string[]): NavigationEngine {
  const engine = new NavigationEngine()
  for (const url of urls) engine.dispatch({ type: 'VISIT', url })
  return engine
}

describe('VISIT', () => {
  it('starts with one tab on the new-tab page', () => {
    const engine = new NavigationEngine()
    expect(tabView(engine.state)).toEqual({ back: [], current: NEW_TAB_URL, forward: [] })
  })

  it('pushes the current page onto the back stack', () => {
    const engine = engineAfter(A, B)
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: B, forward: [] })
  })

  it('records the previous current entry as the parent of the new entry', () => {
    const engine = engineAfter(A)
    const { history } = hashMapGet(engine.state.tabs, engine.state.activeTabId)!
    const entry = hashMapGet(engine.state.entries, history.current)!
    expect(entry.parentId).toBe(history.back.at(-1))
  })

  it('trims surrounding whitespace from the URL', () => {
    const engine = engineAfter(`  ${A}  `)
    expect(tabView(engine.state).current).toBe(A)
  })

  it.each([[''], ['   '], ['no-scheme.test'], ['https://has space.test'], ['https://a.test/\u0000']])(
    'rejects the invalid URL %j without changing state',
    (url) => {
      const engine = engineAfter(A)
      const before = engine.state
      const event = engine.dispatch({ type: 'VISIT', url })
      expect(event.outcome).toBe('rejected')
      expect(event.reason).toBe('INVALID_URL')
      expect(engine.state).toBe(before)
    },
  )

  it('rejects a non-string or missing URL', () => {
    const engine = new NavigationEngine()
    expect(engine.dispatch({ type: 'VISIT', url: 42 }).reason).toBe('INVALID_URL')
    expect(engine.dispatch({ type: 'VISIT' }).reason).toBe('INVALID_URL')
  })

  it('rejects a URL longer than 2048 characters', () => {
    const engine = new NavigationEngine()
    const event = engine.dispatch({ type: 'VISIT', url: `https://a.test/${'x'.repeat(2048)}` })
    expect(event.reason).toBe('INVALID_URL')
  })
})

describe('repeated visits to the same URL', () => {
  it('treats visiting the current URL as a no-op and keeps forward history', () => {
    const engine = engineAfter(A, B)
    engine.dispatch({ type: 'BACK' })
    const before = engine.state
    const event = engine.dispatch({ type: 'VISIT', url: A })
    expect(event.outcome).toBe('noop')
    expect(event.reason).toBe('SAME_URL_AS_CURRENT')
    expect(engine.state).toBe(before)
    expect(tabView(engine.state).forward).toEqual([B])
  })

  it('creates a new, distinct entry when revisiting a URL that is not current', () => {
    const engine = engineAfter(A, B, A)
    const view = tabView(engine.state)
    expect(view).toEqual({ back: [NEW_TAB_URL, A, B], current: A, forward: [] })
    const { history } = hashMapGet(engine.state.tabs, engine.state.activeTabId)!
    expect(history.current).not.toBe(history.back[1])
  })
})

describe('BACK and FORWARD', () => {
  it('moves between pages and back again', () => {
    const engine = engineAfter(A, B, C)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL], current: A, forward: [B, C] })
    engine.dispatch({ type: 'FORWARD' })
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: B, forward: [C] })
  })

  it('treats BACK with an empty back stack as a no-op', () => {
    const engine = new NavigationEngine()
    const before = engine.state
    const event = engine.dispatch({ type: 'BACK' })
    expect(event.outcome).toBe('noop')
    expect(event.reason).toBe('BACK_STACK_EMPTY')
    expect(engine.state).toBe(before)
  })

  it('treats FORWARD with an empty forward stack as a no-op', () => {
    const engine = engineAfter(A)
    const before = engine.state
    const event = engine.dispatch({ type: 'FORWARD' })
    expect(event.outcome).toBe('noop')
    expect(event.reason).toBe('FORWARD_STACK_EMPTY')
    expect(engine.state).toBe(before)
  })

  it('does not create or archive entries', () => {
    const engine = engineAfter(A, B)
    const entryCount = engine.state.entries.size
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'FORWARD' })
    expect(engine.state.entries.size).toBe(entryCount)
    expect(engine.state.archive).toEqual([])
  })
})

describe('forward-history invalidation', () => {
  it('clears the forward stack and archives a single discarded entry', () => {
    const engine = engineAfter(A, B)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: C })
    expect(tabView(engine.state)).toEqual({ back: [NEW_TAB_URL, A], current: C, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[B]])
  })

  it('archives multiple discarded entries nearest-first with fork and replacement links', () => {
    const engine = engineAfter(A, B, C, D)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: E })
    expect(archivedUrls(engine.state)).toEqual([[B, C, D]])

    const [branch] = engine.state.archive
    const { history } = hashMapGet(engine.state.tabs, engine.state.activeTabId)!
    expect(branch!.replacedByEntryId).toBe(history.current)
    expect(hashMapGet(engine.state.entries, branch!.forkEntryId)!.url).toBe(A)
    expect(hashMapGet(engine.state.entries, branch!.entryIds[0]!)!.parentId).toBe(branch!.forkEntryId)
  })

  it('keeps archiving successive branches in order', () => {
    const engine = engineAfter(A, B)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: C })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: D })
    expect(archivedUrls(engine.state)).toEqual([[B], [C]])
    expect(engine.state.archive.map((branch) => branch.id)).toEqual(['branch-1', 'branch-2'])
  })

  it('does not archive anything when the forward stack is empty', () => {
    const engine = engineAfter(A, B, C)
    expect(engine.state.archive).toEqual([])
  })
})

describe('independent tab histories', () => {
  it('navigation in one tab leaves another tab untouched', () => {
    const engine = engineAfter(A, B)
    const firstTab = engine.state.activeTabId
    const firstView = tabView(engine.state)
    engine.dispatch({ type: 'OPEN_TAB', url: C })
    engine.dispatch({ type: 'VISIT', url: D })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: E })

    expect(tabView(engine.state, firstTab)).toEqual(firstView)
    expect(archivedUrls(engine.state, firstTab)).toEqual([])
    expect(tabView(engine.state)).toEqual({ back: [C], current: E, forward: [] })
    expect(archivedUrls(engine.state)).toEqual([[D]])
  })

  it('BACK only affects the active tab', () => {
    const engine = engineAfter(A, B)
    const firstTab = engine.state.activeTabId
    engine.dispatch({ type: 'OPEN_TAB', url: C })
    engine.dispatch({ type: 'VISIT', url: D })
    engine.dispatch({ type: 'BACK' })
    expect(tabView(engine.state).current).toBe(C)
    expect(tabView(engine.state, firstTab)).toEqual({ back: [NEW_TAB_URL, A], current: B, forward: [] })
  })
})

describe('branch archive edge cases', () => {
  function entryUrl(engine: NavigationEngine, id: string): string {
    return hashMapGet(engine.state.entries, id)!.url
  }

  it('archives several branches forked from the same entry', () => {
    const engine = engineAfter(A, B)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: C })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: D })
    const [first, second] = engine.state.archive
    expect(first!.forkEntryId).toBe(second!.forkEntryId)
    expect(entryUrl(engine, first!.forkEntryId)).toBe(A)
    // The first branch's replacement (C) was itself discarded into the second branch.
    expect(second!.entryIds).toEqual([first!.replacedByEntryId])
    expect(archivedUrls(engine.state)).toEqual([[B], [C]])
  })

  it('keeps a branch valid after its fork entry is itself archived', () => {
    const engine = engineAfter(A, B, C)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: D }) // branch-1: fork B, [C]
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: E }) // branch-2: fork A, [B, D]
    const [first, second] = engine.state.archive
    expect(second!.entryIds).toContain(first!.forkEntryId)
    expect(archivedUrls(engine.state)).toEqual([[C], [B, D]])
    expect(validateState(engine.state)).toEqual([])
  })

  it('gives repeated URLs in archived branches distinct entry IDs', () => {
    const engine = engineAfter(A, B, A, B)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: C })
    const [branch] = engine.state.archive
    expect(archivedUrls(engine.state)).toEqual([[B, A, B]])
    expect(new Set(branch!.entryIds).size).toBe(3)
  })

  it('leaves no reference to a closed tab anywhere in the state', () => {
    const engine = engineAfter(A, B)
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: C })
    engine.dispatch({ type: 'OPEN_TAB', url: A })
    engine.dispatch({ type: 'VISIT', url: B })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: D })
    engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-1' })
    expect(validateState(engine.state)).toEqual([])
    expect(JSON.stringify(engine.state)).not.toContain('"tab-1"')
  })
})
