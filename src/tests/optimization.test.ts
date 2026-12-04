/**
 * Phase 7B safeguards: trusted-state validation skipping, structural
 * sharing, single-pass recovery, timeline reuse and storage reuse. Each
 * test names the optimization rule it protects.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { type IDBPDatabase, wrap } from 'idb'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import {
  NavigationEngine,
  adoptState,
  applyCommand,
  cloneState,
  createInitialState,
  engineStateDigest,
  executeCommand,
  isTrustedState,
} from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { acceptPartialRecovery, diagnoseSession, resumeRecovered, resumeSession } from '../engine/recovery'
import { ReplayTimeline, captureSession, engineTimeline, getStateAt, replaySession, verifySessionPrefix } from '../engine/replay'
import { forkSession } from '../engine/whatIf'
import { openSessionStore } from '../storage/sessionStore'
import type { BrowserState } from '../types/browser'
import type { Command } from '../types/events'
import type { ArchivedBranch } from '../types/history'
import type { StorageResult } from '../types/storage'
import { RECOVERY_SCRIPT, recordScript } from './support/faults'

const A = 'https://a.test/'

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

function deepFreezeAll<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) deepFreezeAll(item)
    Object.freeze(value)
  }
  return value
}

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

/** A structurally invalid copy of a valid state: the active tab's next link points nowhere. */
function corrupted(state: BrowserState): BrowserState {
  const copy = cloneState(state)
  hashMapGet(copy.tabs, copy.activeTabId)!.nextId = 'tab-999'
  return copy
}

describe('trusted states (pre-state validation is skipped only for states the engine built itself)', () => {
  it('trusts committed engine states and adopted copies, but not caller objects', () => {
    const engine = recordScript().engine
    expect(isTrustedState(engine.state)).toBe(true)
    expect(isTrustedState(engine.initialState)).toBe(true)
    expect(isTrustedState(adoptState(createInitialState()))).toBe(true)
    expect(isTrustedState(createInitialState())).toBe(false)
    expect(isTrustedState(cloneState(engine.state))).toBe(false)
    expect(isTrustedState(JSON.parse(JSON.stringify(engine.state)))).toBe(false)
    expect(isTrustedState(null)).toBe(false)
  })

  it('copies a frozen but untrusted external state in full and never aliases or freezes its parts', () => {
    const external = Object.freeze(cloneState(recordScript().engine.state))
    const result = applyCommand(external, { type: 'VISIT', url: A })
    expect(result.outcome).toBe('applied')
    const entry = external.entries.buckets.flat()[0]!
    expect(Object.isFrozen(external.entries.buckets)).toBe(false)
    expect(Object.isFrozen(entry.value)).toBe(false)
    const before = JSON.stringify(result.state)
    entry.value.url = 'https://caller-changed.test/'
    external.entries.buckets[0]!.length = 0
    expect(JSON.stringify(result.state)).toBe(before)
  })

  it('fully validates a deep-frozen but invalid external state', () => {
    const frozen = deepFreezeAll(corrupted(recordScript().engine.state))
    expect(isDeepFrozen(frozen)).toBe(true)
    expect(isTrustedState(frozen)).toBe(false)
    const result = applyCommand(frozen, { type: 'BACK' })
    expect(result.reason).toBe('CORRUPTED_STATE')
    expect(result.validation.preState).toBe('invalid')
    expect(result.state).toBe(frozen)
  })

  it('refuses to start an engine from a deep-frozen invalid state', () => {
    const frozen = deepFreezeAll(corrupted(recordScript().engine.state))
    expect(() => new NavigationEngine(frozen)).toThrow('invalid navigation state')
  })

  it('still validates every candidate produced from a trusted state', () => {
    const state = recordScript().engine.state
    expect(isTrustedState(state)).toBe(true)
    const faulty = (candidate: BrowserState, command: Command) => {
      const result = executeCommand(candidate, command)
      hashMapGet(candidate.tabs, candidate.activeTabId)!.prevId = 'tab-999'
      return result
    }
    const result = applyCommand(state, { type: 'VISIT', url: A }, faulty)
    expect(result.reason).toBe('INVARIANT_VIOLATION')
    expect(result.validation.candidate).toBe('invalid')
    expect(result.state).toBe(state)
  })

  it('never trusts a state committed through an injected executor', () => {
    // The executor inserts a frozen branch whose entryIds array stays mutable.
    const engine = new NavigationEngine()
    for (const command of [{ type: 'VISIT', url: A }, { type: 'VISIT', url: 'https://b.test/' }, { type: 'BACK' }]) engine.dispatch(command)
    const sneaky = (candidate: BrowserState, command: Command) => {
      const result = executeCommand(candidate, command)
      candidate.archive = candidate.archive.map((branch) => Object.freeze({ ...branch, entryIds: [...branch.entryIds] }) as ArchivedBranch)
      return result
    }
    const committed = applyCommand(engine.state, { type: 'VISIT', url: 'https://c.test/' }, sneaky)
    expect(committed.outcome).toBe('applied')
    expect(isTrustedState(committed.state)).toBe(false)
    ;(committed.state.archive[0]!.entryIds as string[]).push('entry-99')
    expect(applyCommand(committed.state, { type: 'BACK' }).reason).toBe('CORRUPTED_STATE')
  })

  it('records the same validation report for trusted and untrusted pre-states', () => {
    const engine = recordScript().engine
    const trusted = applyCommand(engine.state, { type: 'VISIT', url: A })
    const untrusted = applyCommand(cloneState(engine.state), { type: 'VISIT', url: A })
    expect(trusted.validation).toEqual(untrusted.validation)
    expect(trusted.state).toEqual(untrusted.state)
    expect(engineStateDigest(trusted.state)).toBe(stateDigest(untrusted.state))
  })
})

describe('structural sharing (unchanged entries and branches are shared between frozen states)', () => {
  it('never changes earlier states, snapshots or audit records', () => {
    const engine = new NavigationEngine()
    const held: { state: BrowserState; json: string }[] = []
    const events: string[] = []
    for (const command of [...RECOVERY_SCRIPT, ...RECOVERY_SCRIPT.slice(0, 12)]) {
      events.push(JSON.stringify(engine.dispatch(command)))
      held.push({ state: engine.state, json: JSON.stringify(engine.state) })
    }
    for (const { state, json } of held) {
      expect(JSON.stringify(state)).toBe(json)
      expect(isDeepFrozen(state)).toBe(true)
    }
    expect(engine.log.map((event) => JSON.stringify(event))).toEqual(events)
  })

  it('shares only frozen records, and an in-place write to one is rejected without effect', () => {
    const engine = recordScript().engine
    const before = JSON.stringify(engine.state)
    const existing = engine.state.entries.buckets.flat()[0]!.key
    const writer = (candidate: BrowserState, command: Command) => {
      const result = executeCommand(candidate, command)
      hashMapGet(candidate.entries, existing)!.url = 'https://overwritten.test/'
      return result
    }
    const result = applyCommand(engine.state, { type: 'VISIT', url: A }, writer)
    expect(result.reason).toBe('EXECUTION_ERROR')
    expect(JSON.stringify(engine.state)).toBe(before)
  })

  it('keeps every container of a new state separate from the previous state', () => {
    const engine = recordScript().engine
    const before = engine.state
    engine.dispatch({ type: 'VISIT', url: A })
    const after = engine.state
    expect(after.tabs).not.toBe(before.tabs)
    expect(after.entries).not.toBe(before.entries)
    expect(after.archive).not.toBe(before.archive)
    expect(after.counters).not.toBe(before.counters)
    for (const { key, value: node } of after.tabs.buckets.flat()) {
      const old = hashMapGet(before.tabs, key)
      if (old) {
        expect(node).not.toBe(old)
        expect(node.history.back).not.toBe(old.history.back)
        expect(node.history.forward).not.toBe(old.history.forward)
      }
    }
  })

  it('keeps parent and alternative sessions isolated', () => {
    const parent = recordScript().engine
    const parentLog = JSON.stringify(parent.log)
    const parentState = JSON.stringify(parent.state)
    const forked = forkSession(parent, { position: 9 })
    if (!forked.ok) throw new Error(forked.failure.code)
    for (const command of RECOVERY_SCRIPT) forked.alternative.dispatch(command)
    expect(JSON.stringify(parent.log)).toBe(parentLog)
    expect(JSON.stringify(parent.state)).toBe(parentState)
    expect(isDeepFrozen(forked.alternative.state)).toBe(true)
    expect(replaySession(captureSession(parent)).ok).toBe(true)
    expect(forked.alternative.verify().ok).toBe(true)
  })
})

describe('NavigationEngine.dispatchIf', () => {
  it('commits exactly what dispatch would, or leaves the engine untouched', () => {
    const a = recordScript().engine
    const b = recordScript().engine
    const stateBefore = a.state
    const logBefore = a.log
    const declined = a.dispatchIf({ type: 'VISIT', url: A }, () => false)
    expect(declined).toBeNull()
    expect(a.state).toBe(stateBefore)
    expect(a.log).toBe(logBefore)
    expect(() => a.dispatchIf({ type: 'VISIT', url: A }, () => { throw new Error('veto') })).toThrow('veto')
    expect(captureSession(a)).toEqual(captureSession(b))
    const accepted = a.dispatchIf({ type: 'VISIT', url: A }, () => true)
    expect(accepted).toEqual(b.dispatch({ type: 'VISIT', url: A }))
    expect(captureSession(a)).toEqual(captureSession(b))
  })
})

describe('single-pass recovery (the diagnosis engine is handed out once)', () => {
  it('returns independent engines when one result is resumed twice', () => {
    const { session } = recordScript()
    const result = diagnoseSession(session)
    const first = resumeRecovered(result)
    const second = resumeRecovered(result)
    expect(first).not.toBe(second)
    expect(first.log).toEqual(second.log)
    expect(first.state).toEqual(second.state)
    first.dispatch({ type: 'VISIT', url: A })
    expect(second.log).toHaveLength(session.eventCount)
    expect(second.state).toEqual(result.verifiedState)
    expect(replaySession(captureSession(first)).ok).toBe(true)
    expect(replaySession(captureSession(second)).ok).toBe(true)
  })

  it('preserves the initial state, sequence numbers, digests and counters', () => {
    const { engine, session } = recordScript()
    const resumed = resumeSession(session)
    if (!resumed.ok) throw new Error(resumed.recovery.status)
    expect(resumed.engine.initialStateDigest).toBe(engine.initialStateDigest)
    expect(resumed.engine.log).toEqual(engine.log)
    expect(resumed.engine.state).toEqual(engine.state)
    expect(resumed.engine.dispatch({ type: 'OPEN_TAB' })).toEqual(engine.dispatch({ type: 'OPEN_TAB' }))
  })

  it('still requires approval for partial recovery and gives independent engines at the verified prefix', () => {
    const { session } = recordScript()
    const damaged = JSON.parse(JSON.stringify(session)) as { events: { outcome: string }[] }
    damaged.events[11]!.outcome = 'noop'
    const result = diagnoseSession(damaged)
    expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
    expect(() => resumeRecovered(result)).toThrow('acceptPartialRecovery')
    expect(() => acceptPartialRecovery(result, { acceptHistoryLoss: false, verifiedPosition: 11 } as never)).toThrow()
    const one = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: 11 }).engine
    const two = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: 11 }).engine
    expect(one).not.toBe(two)
    expect(one.log).toHaveLength(11)
    expect(two.log).toEqual(one.log)
    expect(one.state).toEqual(result.verifiedState)
    one.dispatch({ type: 'BACK' })
    expect(two.log).toHaveLength(11)
  })

  it('never exposes an engine through verifySessionPrefix', () => {
    const verified = verifySessionPrefix(recordScript().session)
    expect(verified.ok).toBe(true)
    expect(Object.values(verified.ok ? verified.prefix : {}).some((v) => v instanceof NavigationEngine)).toBe(false)
  })
})

describe('timeline reuse', () => {
  it('reuses an engine timeline while the log is unchanged and verifies only new events afterwards', () => {
    const engine = recordScript().engine
    const timeline = engineTimeline(engine)
    expect(timeline.verify().ok).toBe(true)
    expect(engineTimeline(engine)).toBe(timeline)
    for (const command of RECOVERY_SCRIPT.slice(0, 5)) engine.dispatch(command)
    const extended = engineTimeline(engine)
    expect(extended).not.toBe(timeline)
    const verified = extended.verify()
    expect(extended.lastReplay).toEqual({ startPosition: RECOVERY_SCRIPT.length, eventsReplayed: 5 })
    expect(verified.ok && verified.state).toEqual(engine.state)
  })

  it('keeps earlier log events and the initial state identical as an engine grows (the precondition for checkpoint inheritance)', () => {
    // engineTimeline only inherits verified states between timelines of the
    // SAME engine. Its content checks (initial state, event prefix) can only
    // matter if this precondition breaks; this test pins the precondition.
    const engine = recordScript().engine
    const initial = engine.initialState
    const initialJson = JSON.stringify(initial)
    const before = engine.log
    const beforeJson = JSON.stringify(before)
    for (const command of RECOVERY_SCRIPT) engine.dispatch(command)
    expect(engine.initialState).toBe(initial)
    expect(JSON.stringify(engine.initialState)).toBe(initialJson)
    expect(engine.log.length).toBe(before.length + RECOVERY_SCRIPT.length)
    before.forEach((event, i) => expect(engine.log[i]).toBe(event))
    expect(JSON.stringify(engine.log.slice(0, before.length))).toBe(beforeJson)
    expect(JSON.stringify(before)).toBe(beforeJson)
  })

  it('never reuses verification for a modified copy of a verified session', () => {
    const engine = recordScript().engine
    expect(engineTimeline(engine).verify().ok).toBe(true)
    const modified = JSON.parse(JSON.stringify(captureSession(engine))) as { events: { outcome: string }[] }
    modified.events[4]!.outcome = 'rejected'
    const result = new ReplayTimeline(modified).verify()
    expect(result.ok).toBe(false)
    expect(!result.ok && result.failure.position).toBe(5)
  })

  it('does not share verified states between engines with different histories', () => {
    const a = new NavigationEngine()
    const b = new NavigationEngine()
    a.dispatch({ type: 'VISIT', url: A })
    b.dispatch({ type: 'VISIT', url: 'https://b.test/' })
    const at = (engine: NavigationEngine) => {
      const result = engineTimeline(engine).stateAt(1)
      return result.ok ? result.state : null
    }
    expect(at(a)).toEqual(a.state)
    expect(at(b)).toEqual(b.state)
  })

  it('answers repeated and neighbouring queries from the recent and tip states, with full-replay results', () => {
    const { session } = recordScript()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 100 })
    expect(timeline.verify().ok).toBe(true)
    timeline.stateAt(session.eventCount)
    expect(timeline.lastReplay).toEqual({ startPosition: session.eventCount, eventsReplayed: 0 })
    timeline.stateAt(7)
    const next = timeline.stateAt(8)
    expect(timeline.lastReplay).toEqual({ startPosition: 7, eventsReplayed: 1 })
    expect(next).toEqual(getStateAt(session, 8))
    expect(timeline.checkpointPositions).toEqual([0])
  })
})

describe('storage reuse', () => {
  async function store() {
    let n = 0
    return value(await openSessionStore({ indexedDB: new IDBFactory(), generateId: () => `id-${++n}`, now: null }))
  }

  it('loads the same record twice into independent engines', async () => {
    const s = await store()
    const engine = recordScript().engine
    value(await s.save(engine, { id: 'r' }))
    const one = value(await s.load('r')).engine!
    const two = value(await s.load('r')).engine!
    expect(one).not.toBe(two)
    one.dispatch({ type: 'VISIT', url: A })
    expect(two.log).toEqual(engine.log)
    s.close()
  })

  it('keeps revision conflicts for concurrent autosaves of a reused engine timeline', async () => {
    const s = await store()
    const engine = recordScript().engine
    value(await s.save(engine, { id: 'r' }))
    engine.dispatch({ type: 'VISIT', url: A })
    const [x, y] = await Promise.all([s.update('r', engine, { expectedRevision: 1 }), s.update('r', engine, { expectedRevision: 1 })])
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1)
    const failed = x.ok ? y : x
    expect(!failed.ok && failed.error.code).toBe('REVISION_CONFLICT')
    expect(value(await s.load('r')).engine!.log).toEqual(engine.log)
    s.close()
  })

  it('reports a parent damaged after the fork position as unverifiable, not verified', async () => {
    const factory = new IDBFactory()
    const s = value(await openSessionStore({ indexedDB: factory, generateId: () => 'x', now: null }))
    const parent = recordScript().engine
    const forked = forkSession(parent, { position: 5 })
    if (!forked.ok) throw new Error(forked.failure.code)
    value(await s.save(parent, { id: 'parent' }))
    value(await s.save(forked.alternative, { id: 'alt', parentRecordId: 'parent' }))
    const db = (await wrap(factory.open('navtrace', 1))) as IDBPDatabase
    const record = (await db.get('sessions', 'parent')) as { session: { events: { outcome: string }[] } }
    record.session.events[15]!.outcome = 'noop'
    await db.put('sessions', record)
    db.close()
    const loaded = value(await s.load('alt'))
    expect(loaded.provenance).toBe('PARENT_UNVERIFIABLE')
    s.close()
  })

  it('still rejects an import whose session was modified, leaving the database unchanged', async () => {
    const source = await store()
    value(await source.save(recordScript().engine, { id: 'r' }))
    const document = JSON.parse(JSON.stringify(value(await source.exportRecords()))) as { records: { session: { events: { outcome: string }[] } }[] }
    document.records[0]!.session.events[3]!.outcome = 'noop'
    const target = await store()
    const imported = await target.importRecords(JSON.stringify(document))
    expect(!imported.ok && imported.error.code).toBe('SESSION_UNVERIFIED')
    expect(value(await target.list())).toEqual([])
    source.close()
    target.close()
  })
})

describe('copy-on-write hash map buckets', () => {
  it('copies a frozen bucket before writing and never changes the shared map', async () => {
    const { createHashMap, hashMapSet, hashMapDelete, hashMapGet: get, verifyHashMap } = await import('../engine/hashMap')
    const base = createHashMap<string>()
    for (let i = 0; i < 6; i++) hashMapSet(base, `k${i}`, `v${i}`)
    deepFreezeAll(base)
    const before = JSON.stringify(base)
    const derived = { buckets: [...base.buckets], size: base.size }
    hashMapSet(derived, 'k1', 'changed')
    expect(hashMapDelete(derived, 'k2')).toBe(true)
    // Untouched buckets stay shared (until a resize rebuilds them all).
    expect(derived.buckets.filter((bucket, i) => bucket === base.buckets[i]).length).toBeGreaterThan(0)
    hashMapSet(derived, 'new', 'added')
    expect(JSON.stringify(base)).toBe(before)
    expect(get(base, 'k1')).toBe('v1')
    expect(get(derived, 'k1')).toBe('changed')
    expect(get(derived, 'new')).toBe('added')
    expect(get(derived, 'k2')).toBeUndefined()
    expect(verifyHashMap(derived)).toEqual([])
    expect(verifyHashMap(base)).toEqual([])
  })

  it('shares unchanged buckets between consecutive engine states', () => {
    const engine = recordScript().engine
    const before = engine.state
    engine.dispatch({ type: 'VISIT', url: A })
    const shared = engine.state.entries.buckets.filter((bucket, i) => bucket === before.entries.buckets[i])
    expect(shared.length).toBeGreaterThan(0)
    expect(shared.every((bucket) => Object.isFrozen(bucket))).toBe(true)
  })
})

describe('default checkpoint density', () => {
  it('spreads the default checkpoint budget over the session, between every 10 and every 100 events', () => {
    const engine = new NavigationEngine()
    for (let i = 0; i < 300; i++) engine.dispatch({ type: 'VISIT', url: `https://p${i % 7}.test/${i}` })
    const session = captureSession(engine)
    const spread = new ReplayTimeline(session)
    spread.verify()
    expect(spread.checkpointPositions.slice(0, 3)).toEqual([0, 10, 20])
    const budget = new ReplayTimeline(session, { maxCheckpoints: 4 })
    budget.verify()
    expect(budget.checkpointPositions).toEqual([0, 100, 200, 300])
    const explicit = new ReplayTimeline(session, { checkpointInterval: 150 })
    explicit.verify()
    expect(explicit.checkpointPositions).toEqual([0, 150, 300])
  })
})
