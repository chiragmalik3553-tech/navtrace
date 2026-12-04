/**
 * Phase 9B: the dashboard's real engine adapter (EngineAdapter).
 * Every assertion is checked against the real engine, replay, what-if,
 * recovery and storage modules; IndexedDB is fake-indexeddb (in memory).
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { EngineAdapter } from '../features/workspace/engine-bridge/EngineAdapter'
import type { Command } from '../features/workspace/engine-bridge/types'
import { DEMO_STEPS } from '../features/workspace/features/demo/demoSteps'
import type { UIApi } from '../features/workspace/features/workspace/uiStore'
import { STARTER_SESSION } from '../features/workspace/content/examples'
import { openSessionStore } from '../storage/sessionStore'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const D = 'https://d.test/'

/** One in-memory IndexedDB per test; several adapters on the same factory simulate a browser refresh or a second tab. */
function storage() {
  const factory = new IDBFactory()
  return { factory, openStore: () => openSessionStore({ indexedDB: factory }) }
}

function run(adapter: EngineAdapter, commands: Command[]) {
  return commands.map((c) => adapter.execute(c))
}

const visits = (...urls: string[]): Command[] => urls.map((url) => ({ type: 'VISIT', url }))

describe('EngineAdapter: live navigation through the real dispatcher', () => {
  it('scenario A: back then visit archives the forward entry and empties the forward stack', () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A, B, C), { type: 'BACK' }])
    const before = adapter.getState().snapshot
    const tab = before.tabs[before.activeTabId]!
    expect(before.entries[tab.currentEntryId]!.url).toBe(B)
    expect(tab.forward.map((id) => before.entries[id]!.url)).toEqual([C])

    const r = adapter.execute({ type: 'VISIT', url: D })
    const s = r.snapshot
    const t = s.tabs[s.activeTabId]!
    expect(r.event.outcome).toBe('APPLIED')
    expect(t.forward).toEqual([])
    expect(s.entries[t.currentEntryId]!.url).toBe(D)
    expect(t.back.map((id) => s.entries[id]!.url)).toEqual(['about:blank', A, B])
    expect(s.archived).toHaveLength(1)
    const branch = s.archived[0]!
    expect(r.event.archivedBranchId).toBe(branch.id)
    expect(branch.entries.map((id) => s.entries[id]!.url)).toEqual([C])
    expect(s.entries[branch.forkEntryId]!.url).toBe(B)
    expect(branch.archivedAtSeq).toBe(r.event.seq)
    // The graph comes from the engine's query API: C is an archived node of that branch.
    const node = s.graphs![s.activeTabId]!.nodes.find((n) => n.id === branch.entries[0])
    expect(node).toMatchObject({ status: 'archived', branchId: branch.id })
  })

  it('scenario B: RESTORE_BRANCH makes the branch active and archives the displaced path', () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A, B, C), { type: 'BACK' }, ...visits(D)])
    const branch = adapter.getState().snapshot.archived[0]!
    const r = adapter.execute({ type: 'RESTORE_BRANCH', branchId: branch.id })
    const s = r.snapshot
    const t = s.tabs[s.activeTabId]!
    expect(r.event.outcome).toBe('APPLIED')
    expect(r.event.restoredBranchId).toBe(branch.id)
    expect(s.entries[t.currentEntryId]!.url).toBe(C)
    expect(s.archived.map((b) => b.id)).not.toContain(branch.id)
    const displaced = s.archived.find((b) => b.id === r.event.archivedBranchId)!
    expect(displaced.entries.map((id) => s.entries[id]!.url)).toEqual([D])
  })

  it('scenario C: tabs keep independent histories and cycle circularly', () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A, B), { type: 'OPEN_TAB' }, ...visits(C), { type: 'OPEN_TAB' }, ...visits(D)])
    let s = adapter.getState().snapshot
    expect(s.ring).toEqual(['tab-1', 'tab-2', 'tab-3'])
    const urls = (tabId: string) => {
      const t = s.tabs[tabId]!
      return [...t.back, t.currentEntryId].map((id) => s.entries[id]!.url)
    }
    expect(urls('tab-1')).toEqual(['about:blank', A, B])
    expect(urls('tab-2')).toEqual(['about:blank', C])
    expect(urls('tab-3')).toEqual(['about:blank', D])
    expect(adapter.execute({ type: 'NEXT_TAB' }).snapshot.activeTabId).toBe('tab-1') // wraps
    expect(adapter.execute({ type: 'PREVIOUS_TAB' }).snapshot.activeTabId).toBe('tab-3') // wraps back
    adapter.execute({ type: 'BACK' })
    s = adapter.getState().snapshot
    expect(s.entries[s.tabs['tab-3']!.currentEntryId]!.url).toBe('about:blank')
    expect(s.entries[s.tabs['tab-1']!.currentEntryId]!.url).toBe(B) // other tabs untouched
  })

  it('reports the engine’s no-ops and rejections without changing state, and keeps getState stable', () => {
    const adapter = new EngineAdapter()
    let notified = 0
    adapter.subscribe(() => notified++)
    const first = adapter.getState()
    expect(adapter.getState()).toBe(first) // same reference until something changes

    const noop = adapter.execute({ type: 'BACK' })
    expect(noop.event).toMatchObject({ outcome: 'NO_OP', reason: 'BACK_STACK_EMPTY', structural: 'PASS', transition: 'PASS' })
    const rejected = adapter.execute({ type: 'VISIT', url: 'not a url' })
    expect(rejected.event).toMatchObject({ outcome: 'REJECTED', reason: 'INVALID_URL', transition: 'SKIPPED' })
    expect(rejected.event.digestAfter).toBe(rejected.event.digestBefore)
    expect(adapter.getState().consistency).toEqual({ kind: 'REJECTED', seq: 2, reason: 'INVALID_URL' })
    expect(adapter.execute({ type: 'CLOSE_TAB' }).event).toMatchObject({ outcome: 'REJECTED', reason: 'CANNOT_CLOSE_LAST_TAB' })
    expect(adapter.execute({ type: 'SWITCH_TAB', tabId: 'tab-9' }).event).toMatchObject({ outcome: 'REJECTED', reason: 'UNKNOWN_TAB' })

    const state = adapter.getState()
    expect(state).not.toBe(first)
    expect(notified).toBe(4)
    expect(state.events.map((e) => [e.seq, e.outcome])).toEqual([[1, 'NO_OP'], [2, 'REJECTED'], [3, 'REJECTED'], [4, 'REJECTED']])
    expect(state.snapshot.digest).toBe(first.snapshot.digest) // nothing was applied
    expect(adapter.validate().every((c) => c.result === 'PASS')).toBe(true)

    adapter.execute({ type: 'VISIT', url: A })
    expect(adapter.getState().consistency).toEqual({ kind: 'CONSISTENT' })
  })

  it('builds the starter session through the real engine (3 tabs, branches, one rejection, one no-op)', () => {
    const adapter = new EngineAdapter({ starter: { name: 'research-session', commands: STARTER_SESSION } })
    const { session, snapshot, events, lastResult } = adapter.getState()
    expect(session).toMatchObject({ name: 'research-session', eventCount: STARTER_SESSION.length, unsaved: true })
    expect(lastResult).toBeNull()
    expect(snapshot.ring).toHaveLength(3)
    expect(snapshot.archived.length).toBeGreaterThan(0)
    expect(events.filter((e) => e.outcome === 'REJECTED').map((e) => e.reason)).toEqual(['INVALID_URL'])
    expect(events.filter((e) => e.outcome === 'NO_OP').map((e) => e.reason)).toEqual(['FORWARD_STACK_EMPTY'])
    expect(events.at(-1)!.digestAfter).toBe(snapshot.digest)
  })
})

describe('EngineAdapter: Time Machine, what-if and recovery are isolated from the live session', () => {
  it('scenario D: historical states are read-only replays', async () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A, B, C), { type: 'BACK' }, ...visits(D)])
    const live = adapter.getState()
    const at2 = await adapter.getStateAt(2)
    const t = at2.tabs[at2.activeTabId]!
    expect(at2.position).toBe(2)
    expect(at2.entries[t.currentEntryId]!.url).toBe(B)
    expect(at2.archived).toEqual([])
    const at0 = await adapter.getStateAt(0)
    expect(Object.values(at0.entries).map((e) => e.url)).toEqual(['about:blank'])
    expect(adapter.getState()).toBe(live) // nothing changed, not even the state object
    expect(adapter.getState().events).toHaveLength(5)
    await expect(adapter.getStateAt(99)).rejects.toThrow()
  })

  it('scenario E: a fork navigates independently, the parent is unchanged and the comparison is lineage-aware', async () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A, B, C), { type: 'BACK' }])
    const parent = adapter.getState()
    const alt = await adapter.fork(3, 'what-if')
    expect(alt).toMatchObject({ kind: 'alternative', parentId: parent.session.id, forkedAtSeq: 3, eventCount: 0 })
    expect(adapter.getState().session.id).toBe(parent.session.id) // still on the parent

    await adapter.loadSession(alt.id)
    adapter.execute({ type: 'VISIT', url: D })
    expect(adapter.getState().session.kind).toBe('alternative')
    await adapter.loadSession(parent.session.id)
    expect(adapter.getState().snapshot.digest).toBe(parent.snapshot.digest)
    expect(adapter.getState().events).toHaveLength(4)

    const c = await adapter.compare(parent.session.id, alt.id)
    expect(c.lineage).toBe('DERIVED')
    expect(c.relationship).toMatchObject({ kind: 'SHARED_HISTORY', ancestry: 'VERIFIED_LINEAGE' })
    expect(c.divergenceSeq).toBe(3)
    // Forked after VISIT C: the parent's path (C now forward) is entirely shared; the alternative continued with D.
    expect(c.sharedPath.map((id) => c.snapshotA.entries[id]!.url)).toEqual(['about:blank', A, B, C])
    expect(c.pathA).toEqual([])
    expect(c.pathB.map((id) => c.snapshotB.entries[id]!.url)).toEqual([D])
    expect(c.onlyB.map((id) => c.snapshotB.entries[id]!.url)).toEqual([D])
    // The alternative's new entry reuses the parent's next raw id: matched by scope, never by raw id.
    expect(c.onlyA).toEqual([])
  })

  it('distinguishes equivalent content of independent sessions from shared ancestry', async () => {
    const adapter = new EngineAdapter()
    const first = adapter.getState().session.id
    run(adapter, visits(A, B))
    const second = (await adapter.newSession('independent')).id
    run(adapter, visits(A, B))
    const c = await adapter.compare(first, second)
    expect(c.lineage).toBe('INDEPENDENT')
    expect(c.relationship).toMatchObject({ kind: 'EQUIVALENT_CONTENT', ancestry: 'NOT_ESTABLISHED' })
  })

  it('scenario F: corrupting a copy is diagnosed and recovered by the real recovery API; the live session is untouched', async () => {
    const adapter = new EngineAdapter()
    run(adapter, [...visits(A), { type: 'OPEN_TAB' }, { type: 'OPEN_TAB' }, ...visits(B, C), { type: 'BACK' }, ...visits(D)])
    const live = adapter.getState()

    const broken = await adapter.runScenario('broken-links')
    expect(broken.status).toBe('FULLY_RECOVERED')
    expect(broken.checks.find((c) => c.id === 'ring')!.result).toBe('FAIL')
    expect(broken.checks.find((c) => c.id === 'rebuilt')).toMatchObject({ result: 'PASS' })
    expect(broken.marks.links).toEqual([['tab-1', 'tab-3']])
    expect(broken.recovered!.digest).toBe(live.snapshot.digest)
    expect(broken.potentialLossEvents).toBe(0)

    for (const id of ['missing-active', 'invalid-history', 'damaged-branch', 'divergent-snapshot']) {
      expect((await adapter.runScenario(id)).status, id).toBe('FULLY_RECOVERED')
    }
    expect((await adapter.runScenario('clean')).status).toBe('HEALTHY')
    const unrecoverable = await adapter.runScenario('damaged-initial-state')
    expect(unrecoverable).toMatchObject({ status: 'UNRECOVERABLE', recovered: null })

    const partial = await adapter.runScenario('modified-event')
    expect(partial.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
    expect(partial.approved).toBe(false)
    expect(partial.firstFailingSeq).toBe(partial.lastVerifiedSeq + 1)
    expect(partial.potentialLossEvents).toBe(live.events.length - partial.lastVerifiedSeq)
    const approved = await adapter.approvePartialRecovery(partial.runId)
    expect(approved.approved).toBe(true)
    expect(approved.recovered!.position).toBe(partial.lastVerifiedSeq)
    for (const id of ['missing-event', 'truncated-log']) expect((await adapter.runScenario(id)).status, id).toBe('PARTIAL_RECOVERY_AVAILABLE')

    await expect(adapter.approvePartialRecovery(broken.runId)).rejects.toThrow(/FULLY_RECOVERED/)
    expect(adapter.getState()).toBe(live) // no scenario touched the live session
  })

  it('refuses scenarios the session cannot support instead of inventing a result', async () => {
    const adapter = new EngineAdapter()
    await expect(adapter.runScenario('damaged-branch')).rejects.toThrow(/no archived branch/)
    await expect(adapter.runScenario('modified-event')).rejects.toThrow(/at least 1 recorded event/)
  })
})

describe('EngineAdapter: IndexedDB persistence', () => {
  it('scenario G: save, reload after a "refresh", continue, export and re-import', async () => {
    const db = storage()
    const tab1 = new EngineAdapter(db)
    run(tab1, [...visits(A, B, C), { type: 'BACK' }, ...visits(D)])
    const id = tab1.getState().session.id
    expect(await tab1.saveSession()).toEqual({ ok: true, revision: 1 })
    tab1.execute({ type: 'BACK' })
    expect(tab1.getState().session.dirty).toBe(true)
    expect(await tab1.saveSession()).toEqual({ ok: true, revision: 2 })
    const saved = tab1.getState()
    await tab1.dispose()

    // A fresh adapter on the same database = the page after a browser refresh.
    const reloaded = new EngineAdapter(db)
    const listed = await reloaded.listSessions()
    expect(listed.find((s) => s.id === id)).toMatchObject({ revision: 2, eventCount: 6, health: 'HEALTHY', unsaved: false })
    await reloaded.loadSession(id)
    const back = reloaded.getState()
    expect(back.snapshot.digest).toBe(saved.snapshot.digest)
    expect(back.events.map((e) => [e.seq, e.outcome, e.digestAfter])).toEqual(saved.events.map((e) => [e.seq, e.outcome, e.digestAfter]))
    expect(back.snapshot.archived.map((b) => b.archivedAtSeq)).toEqual(saved.snapshot.archived.map((b) => b.archivedAtSeq))
    reloaded.execute({ type: 'FORWARD' })
    expect(await reloaded.saveSession()).toEqual({ ok: true, revision: 3 })
    const latest = reloaded.getState().snapshot.digest

    const json = await reloaded.exportSession(id)
    expect(JSON.parse(json)).toMatchObject({ format: 'navtrace.export', records: [{ id, revision: 3 }] })
    const imported = await reloaded.importSession(json)
    expect(imported.id).not.toBe(id) // new id: no collision with the original record
    expect(imported).toMatchObject({ eventCount: 7, health: 'HEALTHY' })
    await reloaded.loadSession(imported.id)
    expect(reloaded.getState().snapshot.digest).toBe(latest)
    expect(reloaded.getState().events).toHaveLength(7)

    await expect(reloaded.importSession('{"format":"navtrace.export","exportVersion":1,"records":[{"id":"x"}]}')).rejects.toThrow(/INVALID_RECORD/)
    await expect(reloaded.importSession('not json')).rejects.toThrow(/INVALID_JSON/)
    expect((await reloaded.listSessions()).filter((s) => !s.unsaved)).toHaveLength(2) // invalid imports added nothing
    await reloaded.dispose()
  })

  it('never overwrites a newer stored revision (two tabs editing the same session)', async () => {
    const db = storage()
    const first = new EngineAdapter(db)
    run(first, visits(A))
    const id = first.getState().session.id
    await first.saveSession()
    const second = new EngineAdapter(db)
    await second.listSessions()
    await second.loadSession(id)
    second.execute({ type: 'VISIT', url: B })
    expect(await second.saveSession()).toEqual({ ok: true, revision: 2 })

    first.execute({ type: 'VISIT', url: C })
    expect(await first.saveSession()).toEqual({ ok: false, reason: 'CONFLICT', storedRevision: 2, localRevision: 1 })
    const copy = await first.saveSessionAsCopy('mine')
    expect(copy).toMatchObject({ name: 'mine', revision: 1, eventCount: 2 })
    await first.dispose()
    await second.dispose()
  })

  it('renames with the expected revision, saves alternatives with their parent, and deletes only on request', async () => {
    const db = storage()
    const adapter = new EngineAdapter(db)
    run(adapter, visits(A, B))
    const parent = adapter.getState().session.id
    await adapter.saveSession()
    const alt = await adapter.fork(1, 'alt')
    await adapter.loadSession(alt.id)
    adapter.execute({ type: 'VISIT', url: C })
    expect(await adapter.saveSession()).toEqual({ ok: true, revision: 1 })
    await adapter.renameSession(parent, 'renamed')
    await expect(adapter.deleteSession(alt.id)).rejects.toThrow(/Load another session/)

    const fresh = new EngineAdapter(db)
    const list = await fresh.listSessions()
    expect(list.find((s) => s.id === parent)).toMatchObject({ name: 'renamed', revision: 2 })
    expect(list.find((s) => s.id === alt.id)).toMatchObject({ kind: 'alternative', parentId: parent, parentName: 'renamed', forkedAtSeq: 1, health: 'HEALTHY' })
    await fresh.deleteSession(alt.id)
    expect((await fresh.listSessions()).some((s) => s.id === alt.id)).toBe(false)
    await adapter.dispose()
    await fresh.dispose()
  })

  it('reports a damaged stored record and saves an approved partial recovery as a new record', async () => {
    const db = storage()
    const adapter = new EngineAdapter(db)
    run(adapter, visits(A, B, C))
    const id = adapter.getState().session.id
    await adapter.saveSession()
    await adapter.dispose()

    // Tamper with the stored record directly (outside NavTrace): change the third event's command.
    const store = await db.openStore()
    if (!store.ok) throw new Error(store.error.message)
    const record = await store.value.getRecord(id)
    store.value.close()
    if (!record.ok) throw new Error(record.error.message)
    const tampered = JSON.parse(JSON.stringify(record.value))
    tampered.session.events[2].command.url = 'https://tampered.test/'
    await putRaw(db.factory, tampered)

    const fresh = new EngineAdapter(db)
    const row = (await fresh.listSessions()).find((s) => s.id === id)!
    expect(row.health).toBe('RECOVERY_AVAILABLE')
    await expect(fresh.loadSession(id)).rejects.toThrow(/PARTIAL_RECOVERY_AVAILABLE/)
    expect(fresh.listScenarios().map((s) => s.id)).toContain(`stored:${id}`)
    const runResult = await fresh.runScenario(`stored:${id}`)
    expect(runResult).toMatchObject({ status: 'PARTIAL_RECOVERY_AVAILABLE', lastVerifiedSeq: 2, firstFailingSeq: 3 })
    await fresh.approvePartialRecovery(runResult.runId)
    const after = await fresh.listSessions()
    expect(after.find((s) => s.id === id)!.health).toBe('RECOVERY_AVAILABLE') // the damaged original is untouched
    expect(after.find((s) => s.name.endsWith('(recovered)'))).toMatchObject({ eventCount: 2, health: 'HEALTHY' })
    await fresh.dispose()
  })
})

describe('Guided demo', () => {
  it('scenario H: runs all 11 steps against the real engine', async () => {
    const adapter = new EngineAdapter(storage())
    const before = adapter.getState().session.id
    const ui = { ui: {}, set: () => {}, go: () => {}, toast: () => {} } as unknown as UIApi
    const memo: Record<string, string> = {}
    expect(DEMO_STEPS).toHaveLength(11)
    for (const step of DEMO_STEPS) await step.run({ adapter, ui, memo })

    const s = adapter.getState()
    expect(s.session).toMatchObject({ name: 'guided-demo', revision: 1, unsaved: false })
    expect(s.session.id).not.toBe(before) // a new session: the user's work was not reset
    expect(s.events.map((e) => e.command.type)).toEqual([
      'OPEN_TAB', 'OPEN_TAB', 'SWITCH_TAB', 'VISIT', 'VISIT', 'VISIT', 'BACK', 'VISIT', 'RESTORE_BRANCH',
    ])
    expect(s.events.every((e) => e.outcome === 'APPLIED')).toBe(true)
    const c = await adapter.compare(memo.orig!, memo.alt!)
    expect(c).toMatchObject({ lineage: 'DERIVED', divergenceSeq: 7 })
    expect((await adapter.listSessions()).map((m) => m.id)).toContain(before)
    await adapter.dispose()
  }, 20_000)
})

/* -- helpers for writing a tampered record straight into the same fake IndexedDB -- */

async function putRaw(factory: IDBFactory, record: unknown) {
  const open = factory.open('navtrace')
  const conn: IDBDatabase = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error) })
  await new Promise<void>((resolve, reject) => {
    const tx = conn.transaction('sessions', 'readwrite')
    tx.objectStore('sessions').put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  conn.close()
}

describe('workspace route isolation', () => {
  const sources = import.meta.glob(['../features/workspace/**/*.{ts,tsx}', '../app/WorkspaceRoute.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const app = import.meta.glob('../App.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

  it('is loaded only through a dynamic import and never pulls in three.js or the landing page', () => {
    expect(app['../App.tsx']).toMatch(/lazy\(\(\) => import\('\.\/app\/WorkspaceRoute'\)\)/)
    expect(app['../App.tsx']).not.toMatch(/from ['"]\.\/app\/WorkspaceRoute['"]/)
    expect(Object.keys(sources).length).toBeGreaterThan(30) // the glob found the module (34 ts/tsx files)
    for (const [path, source] of Object.entries(sources)) {
      expect(source, path).not.toMatch(/from ['"]three['"]/)
      expect(source, path).not.toMatch(/features\/landing/)
      expect(source, path).not.toMatch(/prototype\//)
    }
  })
})
