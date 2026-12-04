/**
 * End-to-end engine integration: one browsing session through every engine
 * module, using only public APIs (no mocks, no React). Storage runs on
 * fake-indexeddb (in-memory IndexedDB for Node).
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { NavigationEngine, cloneState } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { getActivePath, getNavigationGraph, getTabBranches } from '../engine/queries'
import { diagnoseSession, resumeRecovered } from '../engine/recovery'
import { ReplayTimeline, captureSession, replaySession } from '../engine/replay'
import { compareSessions, forkSession } from '../engine/whatIf'
import { serializeExport } from '../storage/exchange'
import { openSessionStore } from '../storage/sessionStore'
import type { BrowserState } from '../types/browser'
import type { StorageResult } from '../types/storage'

const url = (name: string) => `https://${name}.example/`
const currentUrl = (state: BrowserState) => getActivePath(state)!.entries[getActivePath(state)!.currentIndex]!.url

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

describe('NavTrace engine end to end', () => {
  it('browses, branches, restores, inspects, forks, compares, recovers, persists, exports, reimports and resumes', async () => {
    // 1-2. A browsing session visiting several pages.
    const engine = new NavigationEngine()
    for (const page of ['home', 'news', 'article', 'comments']) expect(engine.dispatch({ type: 'VISIT', url: url(page) }).outcome).toBe('applied')
    expect(currentUrl(engine.state)).toBe(url('comments'))

    // 3. Back and Forward.
    engine.dispatch({ type: 'BACK' })
    engine.dispatch({ type: 'BACK' })
    expect(currentUrl(engine.state)).toBe(url('news'))
    engine.dispatch({ type: 'FORWARD' })
    expect(currentUrl(engine.state)).toBe(url('article'))

    // 4. A new visit abandons the forward history (comments) into a branch.
    engine.dispatch({ type: 'VISIT', url: url('sports') })
    const [abandoned] = getTabBranches(engine.state, 'tab-1')!
    expect(abandoned!.entryIds).toHaveLength(1)
    expect(hashMapGet(engine.state.entries, abandoned!.tipEntryId)!.url).toBe(url('comments'))

    // 5. Restore it: comments becomes current again, sports is archived.
    expect(engine.dispatch({ type: 'RESTORE_BRANCH', branchId: abandoned!.id }).outcome).toBe('applied')
    expect(currentUrl(engine.state)).toBe(url('comments'))
    expect(getTabBranches(engine.state, 'tab-1')!.map((b) => b.entryIds.map((id) => hashMapGet(engine.state.entries, id)!.url))).toEqual([[url('sports')]])
    const positionAfterRestore = engine.log.length

    // 6. Open and cycle through tabs; one rejected and one no-op command.
    engine.dispatch({ type: 'OPEN_TAB', url: url('mail') })
    engine.dispatch({ type: 'OPEN_TAB', url: url('maps') })
    expect(engine.state.activeTabId).toBe('tab-3')
    engine.dispatch({ type: 'NEXT_TAB' })
    expect(engine.state.activeTabId).toBe('tab-1')
    engine.dispatch({ type: 'PREVIOUS_TAB' })
    expect(engine.state.activeTabId).toBe('tab-3')
    engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-2' })
    expect(engine.dispatch({ type: 'SWITCH_TAB', tabId: 'tab-9' }).outcome).toBe('rejected')
    expect(engine.dispatch({ type: 'VISIT', url: url('mail') }).outcome).toBe('noop')
    engine.dispatch({ type: 'VISIT', url: url('inbox') })
    expect(engine.state.tabs.size).toBe(3)

    // 7. Inspect an earlier state (just after the restoration) by verified replay.
    const timeline = new ReplayTimeline(captureSession(engine), { checkpointInterval: 4 })
    const earlier = timeline.stateAt(positionAfterRestore)
    expect(earlier.ok).toBe(true)
    if (!earlier.ok) return
    expect(earlier.state.tabs.size).toBe(1)
    expect(currentUrl(earlier.state)).toBe(url('comments'))
    expect(getNavigationGraph(earlier.state)!.nodes.map((node) => node.url)).toEqual(['about:blank', url('home'), url('news'), url('article'), url('comments'), url('sports')])

    // 8. Fork an independent alternative from that earlier position and diverge.
    const forked = forkSession(timeline, { position: positionAfterRestore, id: 'what-if-shopping' })
    expect(forked.ok).toBe(true)
    if (!forked.ok) return
    const alternative = forked.alternative
    alternative.dispatch({ type: 'VISIT', url: url('shop') })
    alternative.dispatch({ type: 'OPEN_TAB', url: url('cart') })
    expect(engine.state.tabs.size).toBe(3) // the original is untouched

    // 9. Compare original and alternative: verified shared history up to the fork.
    const compared = compareSessions(engine, alternative)
    expect(compared.ok).toBe(true)
    if (!compared.ok) return
    expect(compared.comparison.relationship.kind).toBe('SHARED_HISTORY')
    expect(compared.comparison.relationship.ancestry).toBe('VERIFIED_LINEAGE')
    expect(compared.comparison.relationship.commonAncestor!.position).toBe(positionAfterRestore)
    expect(compared.comparison.currentUrls.left).toContain(url('inbox'))
    expect(compared.comparison.currentUrls.right).toContain(url('cart'))

    // 10. Diagnose a deliberately corrupted current-state snapshot and recover from history.
    const corrupted = cloneState(engine.state)
    hashMapGet(corrupted.tabs, corrupted.activeTabId)!.nextId = 'tab-404'
    const diagnosis = diagnoseSession(captureSession(engine), { currentState: corrupted })
    expect(diagnosis.status).toBe('FULLY_RECOVERED')
    expect(diagnosis.report.currentState.corruptionKinds).toContain('TAB_LINKS')
    const recovered = resumeRecovered(diagnosis)
    expect(recovered.state).toEqual(engine.state)
    expect(recovered.log).toEqual(engine.log)

    // 11. Save both sessions.
    const store = value(await openSessionStore({ indexedDB: new IDBFactory(), generateId: () => 'unused', now: null }))
    value(await store.save(recovered, { id: 'main', label: 'Main session' }))
    value(await store.save(alternative, { id: 'what-if', parentRecordId: 'main' }))

    // 12. Export, then reimport into another database.
    const json = serializeExport(value(await store.exportRecords()))
    store.close()
    const elsewhere = value(await openSessionStore({ indexedDB: new IDBFactory(), generateId: () => 'unused', now: null }))
    expect(value(await elsewhere.importRecords(json)).imported.map((m) => m.id)).toEqual(['main', 'what-if'])
    const loadedAlternative = value(await elsewhere.load('what-if'))
    expect(loadedAlternative.provenance).toBe('VERIFIED')
    expect(loadedAlternative.alternative!.log).toEqual(alternative.log)

    // 13. Resume navigation in the reimported main session.
    const loaded = value(await elsewhere.load('main'))
    expect(loaded.status).toBe('HEALTHY')
    const resumed = loaded.engine!
    const recordedEvents = engine.log.length
    resumed.dispatch({ type: 'BACK' })
    resumed.dispatch({ type: 'CLOSE_TAB', tabId: 'tab-3' })
    expect(resumed.state.tabs.size).toBe(2)
    value(await elsewhere.update('main', resumed, { expectedRevision: 1 }))

    // 14. The complete final event history verifies and continues the original exactly.
    const final = value(await elsewhere.load('main')).engine!
    const history = captureSession(final)
    expect(replaySession(history).ok).toBe(true)
    expect(history.eventCount).toBe(recordedEvents + 2)
    expect(history.events.map((event) => event.seq)).toEqual(Array.from({ length: recordedEvents + 2 }, (_, i) => i + 1))
    expect(history.events.slice(0, recordedEvents)).toEqual(engine.log)
    expect(history.events.map((event) => event.outcome)).toEqual([
      ...Array(4).fill('applied'),
      'applied', 'applied', 'applied', // back, back, forward
      'applied', 'applied', // visit sports, restore
      'applied', 'applied', 'applied', 'applied', 'applied', // open, open, next, previous, switch
      'rejected', 'noop', 'applied', // unknown tab, same URL, inbox
      'applied', 'applied', // resumed: back, close tab-3
    ])
    expect(history.initialStateDigest).toBe(engine.initialStateDigest)
    elsewhere.close()
  })
})
