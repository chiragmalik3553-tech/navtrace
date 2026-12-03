import { describe, expect, it } from 'vitest'
import { NavigationEngine } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { NEW_TAB_URL } from '../utils/constants'
import { archivedUrls, tabOrder, tabView } from './support/view'

const A = 'https://a.test/'
const B = 'https://b.test/'

/** Engine with tabs tab-1 .. tab-n; tab-n is active. */
function engineWithTabs(n: number): NavigationEngine {
  const engine = new NavigationEngine()
  for (let i = 1; i < n; i++) engine.dispatch({ type: 'OPEN_TAB' })
  return engine
}

describe('OPEN_TAB', () => {
  it('appends a new tab at the end of the ring and activates it', () => {
    const engine = engineWithTabs(3)
    expect(tabOrder(engine.state)).toEqual(['tab-1', 'tab-2', 'tab-3'])
    expect(engine.state.activeTabId).toBe('tab-3')
  })

  it('opens on the new-tab page by default and on the given URL otherwise', () => {
    const engine = new NavigationEngine()
    engine.dispatch({ type: 'OPEN_TAB' })
    expect(tabView(engine.state)).toEqual({ back: [], current: NEW_TAB_URL, forward: [] })
    engine.dispatch({ type: 'OPEN_TAB', url: A })
    expect(tabView(engine.state)).toEqual({ back: [], current: A, forward: [] })
  })

  it('gives the first entry of a new tab no parent', () => {
    const engine = engineWithTabs(2)
    const node = hashMapGet(engine.state.tabs, 'tab-2')!
    expect(hashMapGet(engine.state.entries, node.history.current)!.parentId).toBeNull()
  })

  it('rejects an invalid URL', () => {
    const engine = new NavigationEngine()
    const before = engine.state
    expect(engine.dispatch({ type: 'OPEN_TAB', url: '' }).reason).toBe('INVALID_URL')
    expect(engine.dispatch({ type: 'OPEN_TAB', url: null }).reason).toBe('INVALID_URL')
    expect(engine.state).toBe(before)
  })

  it('never reuses identifiers of closed tabs', () => {
    const engine = engineWithTabs(2)
    engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-2' })
    engine.dispatch({ type: 'OPEN_TAB' })
    expect(tabOrder(engine.state)).toEqual(['tab-1', 'tab-3'])
  })
})

describe('CLOSE_TAB', () => {
  it('closes the active tab by default and activates the tab to its right', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-2' })
    const event = engine.dispatch({ type: 'CLOSE_TAB' })
    expect(event.outcome).toBe('applied')
    expect(event.tabs.target).toBe('tab-2')
    expect(tabOrder(engine.state)).toEqual(['tab-1', 'tab-3'])
    expect(engine.state.activeTabId).toBe('tab-3')
  })

  it('activates the tab to the left when closing the rightmost active tab', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'CLOSE_TAB' })
    expect(engine.state.activeTabId).toBe('tab-2')
  })

  it('moves the head when the first tab is closed', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-1' })
    engine.dispatch({ type: 'CLOSE_TAB' })
    expect(engine.state.headTabId).toBe('tab-2')
    expect(tabOrder(engine.state)).toEqual(['tab-2', 'tab-3'])
    expect(engine.state.activeTabId).toBe('tab-2')
  })

  it('keeps the active tab when closing a background tab', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-1' })
    expect(engine.state.activeTabId).toBe('tab-3')
    expect(tabOrder(engine.state)).toEqual(['tab-2', 'tab-3'])
  })

  it("removes the closed tab's entries and archived branches only", () => {
    const engine = new NavigationEngine()
    engine.dispatch({ type: 'VISIT', url: A })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: B })
    engine.dispatch({ type: 'OPEN_TAB', url: A })
    engine.dispatch({ type: 'VISIT', url: B })
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'VISIT', url: 'https://c.test/' })
    const tab1View = tabView(engine.state, 'tab-1')
    const tab1Archive = archivedUrls(engine.state, 'tab-1')

    engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-2' })
    expect(engine.state.entries.size).toBe(3)
    expect(engine.state.archive.every((branch) => branch.tabId === 'tab-1')).toBe(true)
    expect(tabView(engine.state, 'tab-1')).toEqual(tab1View)
    expect(archivedUrls(engine.state, 'tab-1')).toEqual(tab1Archive)
  })

  it('rejects closing the final remaining tab', () => {
    const engine = new NavigationEngine()
    const before = engine.state
    const event = engine.dispatch({ type: 'CLOSE_TAB' })
    expect(event.outcome).toBe('rejected')
    expect(event.reason).toBe('CANNOT_CLOSE_LAST_TAB')
    expect(engine.state).toBe(before)
  })

  it('rejects unknown and malformed tab IDs', () => {
    const engine = engineWithTabs(2)
    const before = engine.state
    expect(engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-9' }).reason).toBe('UNKNOWN_TAB')
    expect(engine.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-0' }).reason).toBe('INVALID_TAB_ID')
    expect(engine.dispatch({ type: 'CLOSE_TAB', tabId: 7 }).reason).toBe('INVALID_TAB_ID')
    expect(engine.state).toBe(before)
  })
})

describe('SWITCH_TAB', () => {
  it('activates the given tab', () => {
    const engine = engineWithTabs(3)
    const event = engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-1' })
    expect(event.outcome).toBe('applied')
    expect(engine.state.activeTabId).toBe('tab-1')
  })

  it('treats switching to the active tab as a no-op', () => {
    const engine = engineWithTabs(2)
    const event = engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-2' })
    expect(event.outcome).toBe('noop')
    expect(event.reason).toBe('TAB_ALREADY_ACTIVE')
  })

  it('rejects unknown, malformed and missing tab IDs', () => {
    const engine = engineWithTabs(2)
    expect(engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-5' }).reason).toBe('UNKNOWN_TAB')
    expect(engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-x' }).reason).toBe('INVALID_TAB_ID')
    expect(engine.dispatch({ type: 'SWITCH_TAB' }).reason).toBe('INVALID_TAB_ID')
  })
})

describe('NEXT_TAB and PREVIOUS_TAB', () => {
  it('cycles forward through every tab and wraps from last to first', () => {
    const engine = engineWithTabs(3)
    const seen: string[] = []
    for (let i = 0; i < 4; i++) {
      engine.dispatch({ type: 'NEXT_TAB' })
      seen.push(engine.state.activeTabId)
    }
    expect(seen).toEqual(['tab-1', 'tab-2', 'tab-3', 'tab-1'])
  })

  it('cycles backward and wraps from first to last', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-1' })
    const seen: string[] = []
    for (let i = 0; i < 4; i++) {
      engine.dispatch({ type: 'PREVIOUS_TAB' })
      seen.push(engine.state.activeTabId)
    }
    expect(seen).toEqual(['tab-3', 'tab-2', 'tab-1', 'tab-3'])
  })

  it('reports the newly active tab as the target', () => {
    const engine = engineWithTabs(2)
    const event = engine.dispatch({ type: 'NEXT_TAB' })
    expect(event.tabs).toEqual({ activeBefore: 'tab-2', target: 'tab-1', activeAfter: 'tab-1' })
  })

  it('treats cycling a single tab as a no-op', () => {
    const engine = new NavigationEngine()
    const before = engine.state
    expect(engine.dispatch({ type: 'NEXT_TAB' }).reason).toBe('SINGLE_TAB_CYCLE')
    expect(engine.dispatch({ type: 'PREVIOUS_TAB' }).reason).toBe('SINGLE_TAB_CYCLE')
    expect(engine.state).toBe(before)
  })

  it('does not change any tab history', () => {
    const engine = engineWithTabs(3)
    engine.dispatch({ type: 'VISIT', url: A })
    const views = tabOrder(engine.state).map((id) => tabView(engine.state, id))
    engine.dispatch({ type: 'NEXT_TAB' })
    engine.dispatch({ type: 'PREVIOUS_TAB' })
    engine.dispatch({ type: 'PREVIOUS_TAB' })
    expect(tabOrder(engine.state).map((id) => tabView(engine.state, id))).toEqual(views)
  })
})
