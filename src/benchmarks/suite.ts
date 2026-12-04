/**
 * Reproducible engine benchmark suite (run with `npm run bench`, which uses
 * benchmarks/run.mjs). Benchmark-only code built on the public engine and
 * storage APIs.
 *
 * Every operation has an untimed setup and a timed body. Each body runs
 * `warmups` times unmeasured and then `runs` times measured. "cold"
 * operations get fresh inputs (fresh engines, timelines, databases) before
 * every run, so no cache built by an earlier run can help; "warm"
 * operations reuse the same inputs, so caches built by the warm-up runs
 * apply. Storage timings use fake-indexeddb under Node and say nothing
 * about browser IndexedDB performance.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { NavigationEngine } from '../engine/engine'
import { getActivePath, getAncestry, getBranchEntries, getNavigationGraph, getTabBranches } from '../engine/queries'
import { acceptPartialRecovery, diagnoseSession, resumeSession } from '../engine/recovery'
import { ReplayTimeline, captureSession, getStateAt, replaySession } from '../engine/replay'
import { type AlternativeSession, compareSessions, forkSession, openAlternativeSession } from '../engine/whatIf'
import { serializeExport } from '../storage/exchange'
import { type SessionStore, openSessionStore } from '../storage/sessionStore'
import type { NavigationEvent } from '../types/events'
import type { ReplaySession } from '../types/replay'
import type { StorageResult } from '../types/storage'
import type { AlternativeSessionRecord } from '../types/whatIf'
import { type WorkloadKind, describeState, generateWorkload } from './workloads'

export const SEED = 7_2025
/** Commands an alternative session runs after its fork. */
const ALTERNATIVE_COMMANDS = 50
/** Commands dispatched between an initial save and the measured update. */
const UPDATE_DELTA = 10
const QUERY_BATCH = 10

export interface BenchEnv {
  now: () => number
  /** Heap in use (bytes), when the host can report it. */
  heapUsed?: () => number
  /** Forces garbage collection, when exposed by the host (node --expose-gc). */
  gc?: () => void
}

export interface Fixture {
  kind: WorkloadKind
  size: number
  commands: readonly unknown[]
  engine: NavigationEngine
  session: ReplaySession
  /** Alternative forked at size/2 and advanced by ALTERNATIVE_COMMANDS commands. */
  alternative: AlternativeSession
  alternativeRecord: AlternativeSessionRecord
  shape: { tabs: number; entries: number; branches: number }
  finalEventDigest: string
}

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

/** A fresh, independently owned engine equal to the fixture's, built without any shared cache. */
function freshCopy(fixture: Fixture): NavigationEngine {
  const engine = new NavigationEngine()
  for (const command of fixture.commands) engine.dispatch(command)
  return engine
}

export function buildFixture(kind: WorkloadKind, size: number): Fixture {
  const workload = generateWorkload(kind, size, SEED)
  const session = captureSession(workload.engine)
  const forked = forkSession(workload.engine, { position: Math.floor(size / 2), id: 'bench-alternative' })
  if (!forked.ok) throw new Error(`fork failed: ${forked.failure.code}`)
  generateWorkload(kind, ALTERNATIVE_COMMANDS, SEED + 1, forked.alternative.engine)
  return {
    kind,
    size,
    commands: workload.commands,
    engine: workload.engine,
    session,
    alternative: forked.alternative,
    alternativeRecord: forked.alternative.capture(),
    shape: describeState(workload.engine.state),
    finalEventDigest: session.finalEventDigest,
  }
}

let databaseCounter = 0
async function freshStore(): Promise<SessionStore> {
  return value(await openSessionStore({ indexedDB: new IDBFactory(), name: `bench-${++databaseCounter}`, generateId: () => `gen-${++databaseCounter}`, now: null }))
}

/** A session whose event at 75% has a modified command (detected as COMMAND_MODIFIED). */
function damagedSession(session: ReplaySession): unknown {
  const copy = JSON.parse(JSON.stringify(session)) as { events: NavigationEvent[] }
  const index = Math.floor(copy.events.length * 0.75)
  ;(copy.events[index] as { command: unknown }).command = { type: 'VISIT', url: 'https://tampered.example/' }
  return copy
}

export interface Operation {
  name: string
  group: string
  cache: 'cold' | 'warm' | 'n/a'
  description: string
  /** Untimed; called once before the warm-ups. */
  setup?: (fixture: Fixture) => Promise<unknown> | unknown
  /** Untimed; called before every warm-up and measured run (cold inputs). */
  setupEach?: (fixture: Fixture, shared: unknown) => Promise<unknown> | unknown
  run: (fixture: Fixture, input: unknown) => Promise<unknown> | unknown
  teardownEach?: (input: unknown) => Promise<void> | void
}

const positions = (size: number) => Array.from({ length: QUERY_BATCH }, (_, i) => Math.floor(((i * 7919) % (QUERY_BATCH * 13)) / (QUERY_BATCH * 13) * size))

export const OPERATIONS: Operation[] = [
  {
    name: 'live.dispatch', group: 'live', cache: 'n/a',
    description: 'Fresh engine executes every workload command (dispatch: validate, execute, validate, digest, log).',
    run: (f) => { const engine = new NavigationEngine(); for (const command of f.commands) engine.dispatch(command) },
  },
  {
    name: 'replay.verify', group: 'replay', cache: 'cold',
    description: 'replaySession: full deterministic replay and verification of the captured session.',
    run: (f) => { if (!replaySession(f.session).ok) throw new Error('replay failed') },
  },
  {
    name: 'timeline.query-one-shot', group: 'timeline', cache: 'cold',
    description: 'getStateAt(session, size/2): one historical query with no checkpoint cache.',
    run: (f) => { if (!getStateAt(f.session, Math.floor(f.size / 2)).ok) throw new Error('query failed') },
  },
  {
    name: 'timeline.checkpoint-build', group: 'timeline', cache: 'cold',
    description: 'new ReplayTimeline(session).verify(): full verification while storing checkpoints (default interval 100).',
    run: (f) => { if (!new ReplayTimeline(f.session).verify().ok) throw new Error('verify failed') },
  },
  {
    name: 'timeline.query-warm', group: 'timeline', cache: 'warm',
    description: `${QUERY_BATCH} stateAt queries at spread positions on an already verified ReplayTimeline (checkpoint-assisted).`,
    setup: (f) => { const t = new ReplayTimeline(f.session); t.verify(); return t },
    run: (f, t) => { for (const p of positions(f.size)) if (!(t as ReplayTimeline).stateAt(p).ok) throw new Error('query failed') },
  },
  {
    name: 'graph.all-tabs', group: 'queries', cache: 'n/a',
    description: 'getNavigationGraph for every open tab of the final state.',
    run: (f) => { for (const { value: tab } of f.engine.state.tabs.buckets.flat()) getNavigationGraph(f.engine.state, tab.id) },
  },
  {
    name: 'branch.queries', group: 'queries', cache: 'n/a',
    description: 'Per tab: getTabBranches, getActivePath and the ancestry of every live entry; getBranchEntries for every branch.',
    run: (f) => {
      const state = f.engine.state
      for (const { value: tab } of state.tabs.buckets.flat()) {
        getTabBranches(state, tab.id)
        for (const entry of getActivePath(state, tab.id)!.entries) getAncestry(state, entry.id)
      }
      for (const branch of state.archive) getBranchEntries(state, branch.id)
    },
  },
  {
    name: 'recovery.diagnose', group: 'recovery', cache: 'cold',
    description: 'diagnoseSession(session) on a healthy session.',
    run: (f) => { if (diagnoseSession(f.session).status !== 'HEALTHY') throw new Error('not healthy') },
  },
  {
    name: 'recovery.resume', group: 'recovery', cache: 'cold',
    description: 'resumeSession(session): diagnosis plus a live engine continuing the session.',
    run: (f) => { if (!resumeSession(f.session).ok) throw new Error('not resumed') },
  },
  {
    name: 'recovery.partial-accept', group: 'recovery', cache: 'cold',
    description: 'diagnoseSession of a session damaged at 75% plus acceptPartialRecovery (explicit approval).',
    setup: (f) => damagedSession(f.session),
    run: (_f, damaged) => {
      const result = diagnoseSession(damaged)
      if (result.status !== 'PARTIAL_RECOVERY_AVAILABLE') throw new Error('expected partial')
      acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: result.verifiedPosition })
    },
  },
  {
    name: 'whatif.fork-cold', group: 'what-if', cache: 'cold',
    description: 'forkSession(engine, position size/2), FULL_SESSION verification, on a freshly built engine every run.',
    setupEach: (f) => freshCopy(f),
    run: (f, engine) => { if (!forkSession(engine, { position: Math.floor(f.size / 2) }).ok) throw new Error('fork failed') },
  },
  {
    name: 'whatif.fork-warm', group: 'what-if', cache: 'warm',
    description: 'forkSession on the same unchanged engine repeatedly.',
    run: (f) => { if (!forkSession(f.engine, { position: Math.floor(f.size / 2) }).ok) throw new Error('fork failed') },
  },
  {
    name: 'whatif.compare-cold', group: 'what-if', cache: 'cold',
    description: 'compareSessions(engine, alternative record) with a freshly built engine every run.',
    setupEach: (f) => freshCopy(f),
    run: (f, engine) => { if (!compareSessions(engine, f.alternativeRecord).ok) throw new Error('compare failed') },
  },
  {
    name: 'whatif.compare-warm', group: 'what-if', cache: 'warm',
    description: 'compareSessions(engine, alternative) on the same live objects repeatedly.',
    run: (f) => { if (!compareSessions(f.engine, f.alternative).ok) throw new Error('compare failed') },
  },
  {
    name: 'whatif.open-alternative', group: 'what-if', cache: 'cold',
    description: 'openAlternativeSession(record): lineage checks, diagnosis and resumption of the alternative.',
    run: (f) => { if (!openAlternativeSession(f.alternativeRecord).ok) throw new Error('open failed') },
  },
  {
    name: 'storage.save', group: 'storage', cache: 'cold',
    description: 'SessionStore.save of a freshly built engine into an empty fake-indexeddb database.',
    setupEach: async (f) => ({ store: await freshStore(), engine: freshCopy(f) }),
    run: async (_f, input) => { const { store, engine } = input as { store: SessionStore; engine: NavigationEngine }; value(await store.save(engine, { id: 's' })) },
    teardownEach: (input) => (input as { store: SessionStore }).store.close(),
  },
  {
    name: 'storage.update-autosave', group: 'storage', cache: 'warm',
    description: `SessionStore.update after ${UPDATE_DELTA} more commands on an engine that was saved before (autosave pattern).`,
    setupEach: async (f) => {
      const store = await freshStore()
      const engine = freshCopy(f)
      value(await store.save(engine, { id: 's' }))
      generateWorkload(f.kind, UPDATE_DELTA, SEED + 2, engine)
      return { store, engine }
    },
    run: async (_f, input) => { const { store, engine } = input as { store: SessionStore; engine: NavigationEngine }; value(await store.update('s', engine, { expectedRevision: 1 })) },
    teardownEach: (input) => (input as { store: SessionStore }).store.close(),
  },
  {
    name: 'storage.load', group: 'storage', cache: 'cold',
    description: 'SessionStore.load of a stored normal session (structural checks, diagnosis, live engine).',
    setup: async (f) => { const store = await freshStore(); value(await store.save(f.engine, { id: 's' })); return store },
    run: async (_f, store) => { if (!value(await (store as SessionStore).load('s')).engine) throw new Error('not loaded') },
  },
  {
    name: 'storage.load-alternative', group: 'storage', cache: 'cold',
    description: 'SessionStore.load of a stored alternative, including provenance verification against its stored parent.',
    setup: async (f) => {
      const store = await freshStore()
      value(await store.save(f.engine, { id: 'parent' }))
      value(await store.save(f.alternative, { id: 'alt', parentRecordId: 'parent' }))
      return store
    },
    run: async (_f, store) => { if (value(await (store as SessionStore).load('alt')).provenance !== 'VERIFIED') throw new Error('provenance not verified') },
  },
  {
    name: 'storage.export', group: 'storage', cache: 'n/a',
    description: 'exportRecords + serializeExport of a parent and an alternative.',
    setup: async (f) => {
      const store = await freshStore()
      value(await store.save(f.engine, { id: 'parent' }))
      value(await store.save(f.alternative, { id: 'alt', parentRecordId: 'parent' }))
      return store
    },
    run: async (_f, store) => serializeExport(value(await (store as SessionStore).exportRecords())),
  },
  {
    name: 'storage.import', group: 'storage', cache: 'cold',
    description: 'importRecords of the exported parent + alternative JSON into an empty database (full verification of both).',
    setup: async (f) => {
      const store = await freshStore()
      value(await store.save(f.engine, { id: 'parent' }))
      value(await store.save(f.alternative, { id: 'alt', parentRecordId: 'parent' }))
      const json = serializeExport(value(await store.exportRecords()))
      store.close()
      return json
    },
    setupEach: async (_f, json) => ({ store: await freshStore(), json }),
    run: async (_f, input) => { const { store, json } = input as { store: SessionStore; json: string }; value(await store.importRecords(json)) },
    teardownEach: (input) => (input as { store: SessionStore }).store.close(),
  },
]

export interface Measurement {
  operation: string
  group: string
  cache: string
  workload: WorkloadKind
  size: number
  warmups: number
  runs: number
  timesMs: number[]
  medianMs: number
  minMs: number
  maxMs: number
  /** Median absolute deviation, as a fraction of the median. */
  madRatio: number
  /** Only reported with at least 20 runs. */
  p90Ms: number | null
}

export function summarize(times: number[]): Pick<Measurement, 'medianMs' | 'minMs' | 'maxMs' | 'madRatio' | 'p90Ms'> {
  const sorted = [...times].sort((a, b) => a - b)
  const quantile = (q: number) => {
    const index = (sorted.length - 1) * q
    const low = Math.floor(index)
    const high = Math.ceil(index)
    return sorted[low]! + (sorted[high]! - sorted[low]!) * (index - low)
  }
  const median = quantile(0.5)
  const deviations = sorted.map((t) => Math.abs(t - median)).sort((a, b) => a - b)
  const mad = deviations[Math.floor((deviations.length - 1) / 2)]! / 2 + deviations[Math.ceil((deviations.length - 1) / 2)]! / 2
  return {
    medianMs: median,
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
    madRatio: median > 0 ? mad / median : 0,
    p90Ms: sorted.length >= 20 ? quantile(0.9) : null,
  }
}

export async function measure(operation: Operation, fixture: Fixture, env: BenchEnv, warmups: number, runs: number): Promise<Measurement> {
  const shared = operation.setup ? await operation.setup(fixture) : undefined
  const times: number[] = []
  for (let i = 0; i < warmups + runs; i++) {
    const input = operation.setupEach ? await operation.setupEach(fixture, shared) : shared
    env.gc?.()
    const start = env.now()
    await operation.run(fixture, input)
    const elapsed = env.now() - start
    if (operation.teardownEach) await operation.teardownEach(input)
    if (i >= warmups) times.push(elapsed)
  }
  if (shared && typeof (shared as { close?: unknown }).close === 'function') (shared as SessionStore).close()
  return {
    operation: operation.name,
    group: operation.group,
    cache: operation.cache,
    workload: fixture.kind,
    size: fixture.size,
    warmups,
    runs,
    timesMs: times,
    ...summarize(times),
  }
}

export interface MemoryMeasurement {
  probe: string
  workload: WorkloadKind
  size: number
  /** Heap retained by the probe's object after garbage collection (bytes, median of samples). */
  retainedBytes: number
  samples: number
}

/** Retained heap of objects built by `make` (requires gc and heapUsed). */
async function retained(env: BenchEnv, make: () => unknown, samples = 3): Promise<number[]> {
  const results: number[] = []
  for (let i = 0; i < samples; i++) {
    env.gc!()
    env.gc!()
    const before = env.heapUsed!()
    let kept: unknown = make()
    env.gc!()
    env.gc!()
    results.push(env.heapUsed!() - before)
    if (kept === null) console.log('unreachable')
    kept = null
  }
  return results
}

export const MEMORY_PROBES: { name: string; description: string; make: (f: Fixture) => unknown }[] = [
  { name: 'engine', description: 'A live engine after all workload commands (initial state, current state, frozen log).', make: (f) => freshCopy(f) },
  { name: 'timeline-verified', description: 'A ReplayTimeline after verify(), holding its default checkpoints (interval 100, max 64).', make: (f) => { const t = new ReplayTimeline(f.session); t.verify(); return t } },
  { name: 'diagnosis-result', description: 'A HEALTHY diagnoseSession result before resumption.', make: (f) => diagnoseSession(f.session) },
  { name: 'resumed-engine', description: 'The engine returned by resumeSession (with its recovery result).', make: (f) => resumeSession(f.session) },
]

export async function measureMemory(fixture: Fixture, env: BenchEnv): Promise<MemoryMeasurement[]> {
  if (!env.gc || !env.heapUsed) return []
  const out: MemoryMeasurement[] = []
  for (const probe of MEMORY_PROBES) {
    const samples = await retained(env, () => probe.make(fixture))
    out.push({ probe: probe.name, workload: fixture.kind, size: fixture.size, retainedBytes: summarize(samples).medianMs, samples: samples.length })
  }
  return out
}
