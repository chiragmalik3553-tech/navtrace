/**
 * Storage tests run against fake-indexeddb, an in-memory implementation of
 * the IndexedDB API for Node (real transaction and abort semantics, not
 * real browser storage). Each test uses its own isolated IDBFactory.
 * Quota and write failures are SIMULATED by making the fake object store's
 * put() throw; they are not real browser quota conditions.
 *
 * `fake-indexeddb/auto` installs the IndexedDB interface globals
 * (IDBRequest, IDBTransaction, ...), which idb needs for its instanceof
 * checks, exactly as a browser provides them.
 */
import 'fake-indexeddb/auto'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { type IDBPDatabase, wrap } from 'idb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NavigationEngine } from '../engine/engine'
import { captureSession, verifySession } from '../engine/replay'
import { forkSession } from '../engine/whatIf'
import { serializeExport } from '../storage/exchange'
import { type SessionStore, type SessionStoreOptions, classifyStorageError, openSessionStore } from '../storage/sessionStore'
import type { ExportDocument, StorageResult, StoredSessionRecord } from '../types/storage'
import { RECOVERY_SCRIPT, injectSessionFault, injectStateFault, recordScript } from './support/faults'

const N = RECOVERY_SCRIPT.length

afterEach(() => vi.restoreAllMocks())

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

function errorCode(result: StorageResult<unknown>): string {
  if (result.ok) throw new Error('expected a storage error')
  return result.error.code
}

async function openStore(factory: IDBFactory = new IDBFactory(), options: SessionStoreOptions = {}): Promise<SessionStore> {
  let n = 0
  return value(await openSessionStore({ indexedDB: factory, generateId: () => `gen-${++n}`, now: () => '2026-01-01T00:00:00.000Z', ...options }))
}

/** Direct access to the database, used only to plant damaged records as a fault fixture. */
async function rawDb(factory: IDBFactory): Promise<IDBPDatabase> {
  return (await wrap(factory.open('navtrace', 1))) as IDBPDatabase
}

async function plant(factory: IDBFactory, record: unknown): Promise<void> {
  const db = await rawDb(factory)
  await db.put('sessions', record)
  db.close()
}

function snapshotOf(engine: NavigationEngine): string {
  return JSON.stringify({ session: captureSession(engine), state: engine.state })
}

describe('opening the database', () => {
  it('initializes an empty store', async () => {
    const store = await openStore()
    expect(value(await store.list())).toEqual([])
    expect(value(await store.exists('missing'))).toBe(false)
  })

  it('reports unavailable IndexedDB and a database from a newer schema', async () => {
    vi.stubGlobal('indexedDB', undefined)
    expect(errorCode(await openSessionStore({ generateId: () => 'x' }))).toBe('STORAGE_UNAVAILABLE')
    vi.unstubAllGlobals()
    const factory = new IDBFactory()
    const newer = (await wrap(factory.open('navtrace', 7))) as IDBPDatabase
    newer.close()
    expect(errorCode(await openSessionStore({ indexedDB: factory }))).toBe('UNSUPPORTED_STORAGE_VERSION')
  })

  it('keeps data across reopening', async () => {
    const factory = new IDBFactory()
    const first = await openStore(factory)
    const { engine } = recordScript()
    value(await first.save(engine, { id: 'kept' }))
    first.close()
    const second = await openStore(factory)
    const loaded = value(await second.load('kept'))
    expect(loaded.engine!.log).toEqual(engine.log)
  })
})

describe('saving and loading normal sessions', () => {
  it('round-trips history, counters and digest chain, and continues the sequence', async () => {
    const store = await openStore()
    const { engine } = recordScript()
    const before = snapshotOf(engine)
    const metadata = value(await store.save(engine, { id: 'main', label: 'Main' }))
    expect(metadata).toMatchObject({ id: 'main', kind: 'NORMAL', label: 'Main', revision: 1, eventCount: N, parentRecordId: null, lineage: null, createdAt: '2026-01-01T00:00:00.000Z' })
    expect(snapshotOf(engine)).toBe(before)

    const loaded = value(await store.load('main'))
    expect(loaded.status).toBe('HEALTHY')
    const resumed = loaded.engine!
    expect(resumed.initialState).toEqual(engine.initialState)
    expect(resumed.log).toEqual(engine.log)
    expect(resumed.state).toEqual(engine.state)
    expect(resumed.state.counters).toEqual(engine.state.counters)
    expect(resumed.dispatch({ type: 'VISIT', url: 'https://after.test/' }).seq).toBe(N + 1)
    expect(verifySession(captureSession(resumed)).ok).toBe(true)
  })

  it('generates unique IDs when none are given and lists metadata without replaying', async () => {
    const store = await openStore()
    const a = value(await store.save(recordScript(RECOVERY_SCRIPT.slice(0, 3)).engine, { label: 'a' }))
    const b = value(await store.save(recordScript(RECOVERY_SCRIPT.slice(0, 5)).engine, { label: 'b' }))
    expect([a.id, b.id]).toEqual(['gen-1', 'gen-2'])
    expect(value(await store.list()).map((m) => [m.id, m.label, m.eventCount])).toEqual([['gen-1', 'a', 3], ['gen-2', 'b', 5]])
  })

  it('refuses to overwrite an existing ID or save with invalid input', async () => {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 'taken' }))
    expect(errorCode(await store.save(new NavigationEngine(), { id: 'taken' }))).toBe('ALREADY_EXISTS')
    expect(value(await store.load('taken')).engine!.log).toHaveLength(N)
    expect(errorCode(await store.save(engine, { id: 'has space' }))).toBe('INVALID_ID')
    expect(errorCode(await store.save(engine, { label: 'x'.repeat(201) }))).toBe('INVALID_LABEL')
    expect(errorCode(await store.save({} as NavigationEngine))).toBe('INVALID_OPTIONS')
    expect(errorCode(await store.load('nope'))).toBe('NOT_FOUND')
  })
})

describe('updates, renames, deletion and conflicts', () => {
  it('updates with a continuation and bumps the revision', async () => {
    const store = await openStore()
    const { engine } = recordScript(RECOVERY_SCRIPT.slice(0, 5))
    value(await store.save(engine, { id: 's' }))
    engine.dispatch({ type: 'VISIT', url: 'https://more.test/' })
    const updated = value(await store.update('s', engine, { expectedRevision: 1 }))
    expect(updated).toMatchObject({ revision: 2, eventCount: 6 })
    expect(value(await store.load('s')).engine!.log).toEqual(engine.log)
  })

  it('refuses stale revisions and unrelated sessions, but allows an explicit replace', async () => {
    const store = await openStore()
    const { engine } = recordScript(RECOVERY_SCRIPT.slice(0, 5))
    value(await store.save(engine, { id: 's' }))
    expect(errorCode(await store.update('s', engine, { expectedRevision: 7 }))).toBe('REVISION_CONFLICT')
    const unrelated = recordScript(RECOVERY_SCRIPT.slice(5, 9)).engine
    expect(errorCode(await store.update('s', unrelated, { expectedRevision: 1 }))).toBe('UNRELATED_SESSION')
    expect(value(await store.load('s')).engine!.log).toEqual(engine.log)
    expect(value(await store.replace('s', unrelated, { expectedRevision: 1, label: 'replaced' }))).toMatchObject({ revision: 2, label: 'replaced' })
    expect(value(await store.load('s')).engine!.log).toEqual(unrelated.log)
  })

  it('lets exactly one of two concurrent updates of the same revision win', async () => {
    const store = await openStore()
    const engine = recordScript(RECOVERY_SCRIPT.slice(0, 5)).engine
    value(await store.save(engine, { id: 's' }))
    const left = new NavigationEngine(engine.initialState)
    const right = new NavigationEngine(engine.initialState)
    for (const event of engine.log) {
      left.dispatch(event.command)
      right.dispatch(event.command)
    }
    left.dispatch({ type: 'VISIT', url: 'https://left.test/' })
    right.dispatch({ type: 'VISIT', url: 'https://right.test/' })
    const results = await Promise.all([store.update('s', left, { expectedRevision: 1 }), store.update('s', right, { expectedRevision: 1 })])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.map((r) => (r.ok ? 'ok' : r.error.code)).sort()).toEqual(['REVISION_CONFLICT', 'ok'])
    const winner = results[0]!.ok ? left : right
    expect(value(await store.load('s')).engine!.log).toEqual(winner.log)
  })

  it('renames and deletes with revision checks, without cascading to children', async () => {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 'parent' }))
    const alt = forkSession(engine, { position: 9 })
    if (!alt.ok) throw new Error('fork')
    value(await store.save(alt.alternative, { id: 'child', parentRecordId: 'parent' }))
    expect(value(await store.rename('parent', 'Renamed', { expectedRevision: 1 }))).toMatchObject({ label: 'Renamed', revision: 2 })
    expect(errorCode(await store.rename('parent', 'Again', { expectedRevision: 1 }))).toBe('REVISION_CONFLICT')
    expect(errorCode(await store.delete('parent', { expectedRevision: 1 }))).toBe('REVISION_CONFLICT')
    value(await store.delete('parent', { expectedRevision: 2 }))
    expect(value(await store.exists('parent'))).toBe(false)
    expect(value(await store.exists('child'))).toBe(true)
    expect(errorCode(await store.delete('parent'))).toBe('NOT_FOUND')
  })

  it('leaves the previous record intact when a write fails (simulated quota error)', async () => {
    const store = await openStore()
    const { engine } = recordScript(RECOVERY_SCRIPT.slice(0, 5))
    value(await store.save(engine, { id: 's' }))
    const before = value(await store.getRecord('s'))
    engine.dispatch({ type: 'VISIT', url: 'https://more.test/' })
    const original = IDBObjectStore.prototype.put
    let calls = 0
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      // The record write succeeds; the metadata write in the same transaction fails.
      if (++calls === 2) throw new DOMException('simulated', 'QuotaExceededError')
      return original.apply(this, args)
    })
    expect(errorCode(await store.update('s', engine, { expectedRevision: 1 }))).toBe('QUOTA_EXCEEDED')
    vi.restoreAllMocks()
    expect(value(await store.getRecord('s'))).toEqual(before)
    expect(value(await store.list())[0]).toMatchObject({ revision: 1, eventCount: 5 })
  })

  it('classifies storage exceptions', () => {
    expect(classifyStorageError(new DOMException('x', 'QuotaExceededError')).code).toBe('QUOTA_EXCEEDED')
    expect(classifyStorageError(new DOMException('x', 'VersionError')).code).toBe('UNSUPPORTED_STORAGE_VERSION')
    expect(classifyStorageError(new DOMException('x', 'TransactionInactiveError')).code).toBe('TRANSACTION_FAILED')
    expect(classifyStorageError(new Error('other')).code).toBe('STORAGE_FAILURE')
  })
})

describe('alternative sessions', () => {
  async function family() {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 'root' }))
    const first = forkSession(engine, { position: 13, id: 'alt-1' })
    if (!first.ok) throw new Error('fork')
    first.alternative.dispatch({ type: 'VISIT', url: 'https://alt.test/' })
    value(await store.save(first.alternative, { id: 'child', parentRecordId: 'root' }))
    const second = forkSession(first.alternative, { id: 'alt-2' })
    if (!second.ok) throw new Error('fork')
    second.alternative.dispatch({ type: 'OPEN_TAB' })
    value(await store.save(second.alternative, { id: 'grandchild', parentRecordId: 'child' }))
    return { store, engine, first: first.alternative, second: second.alternative }
  }

  it('saves and loads alternatives with lineage and verified provenance, including nested forks', async () => {
    const { store, first, second } = await family()
    const child = value(await store.load('child'))
    expect(child).toMatchObject({ status: 'HEALTHY', provenance: 'VERIFIED' })
    expect(child.alternative!.lineage).toEqual(first.lineage)
    expect(child.alternative!.log).toEqual(first.log)
    expect(child.alternative!.dispatch({ type: 'BACK' }).seq).toBe(2)
    const grandchild = value(await store.load('grandchild'))
    expect(grandchild).toMatchObject({ provenance: 'VERIFIED', metadata: { kind: 'ALTERNATIVE', lineage: { depth: 2 } } })
    expect(grandchild.alternative!.state).toEqual(second.state)
  })

  it('loads an alternative whose parent was deleted, with provenance unavailable rather than fabricated', async () => {
    const { store } = await family()
    value(await store.delete('root'))
    const child = value(await store.load('child'))
    expect(child.status).toBe('HEALTHY')
    expect(child.provenance).toBe('PARENT_UNAVAILABLE')
    expect(child.alternative).not.toBeNull()
  })

  it('distinguishes missing references, missing parents and mismatched parents', async () => {
    const { store, engine } = await family()
    const loose = forkSession(engine, { position: 4 })
    if (!loose.ok) throw new Error('fork')
    value(await store.save(loose.alternative, { id: 'loose' }))
    expect(value(await store.load('loose')).provenance).toBe('PARENT_UNAVAILABLE')
    expect(errorCode(await store.save(loose.alternative, { id: 'x', parentRecordId: 'ghost' }))).toBe('PARENT_NOT_FOUND')
    value(await store.save(recordScript(RECOVERY_SCRIPT.slice(0, 2)).engine, { id: 'stranger' }))
    value(await store.save(loose.alternative, { id: 'mislinked', parentRecordId: 'stranger' }))
    expect(value(await store.load('mislinked')).provenance).toBe('MISMATCH')
  })
})

describe('damaged storage and recovery', () => {
  async function withDamagedRecord(fault: Parameters<typeof injectSessionFault>[1], index: number) {
    const factory = new IDBFactory()
    const store = await openStore(factory)
    const { engine, states } = recordScript()
    value(await store.save(engine, { id: 'damaged' }))
    const record = value(await store.getRecord('damaged'))
    const damaged = { ...record, session: injectSessionFault(record.session, fault, index).session }
    await plant(factory, damaged)
    return { store, engine, states, damaged }
  }

  it('recovers a damaged current-state snapshot from a healthy stored session', async () => {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 's' }))
    const loaded = value(await store.load('s', { currentState: injectStateFault(engine.state, 'BROKEN_TAB_LINK') }))
    expect(loaded.status).toBe('FULLY_RECOVERED')
    expect(loaded.engine!.state).toEqual(engine.state)
  })

  it('reports a corrupted event log, keeps the record, and requires approval to save a recovered copy', async () => {
    const { store, states, damaged, engine } = await withDamagedRecord('OUTCOME', 9)
    const loaded = value(await store.load('damaged'))
    expect(loaded).toMatchObject({ status: 'PARTIAL_RECOVERY_AVAILABLE', engine: null })
    expect(loaded.recovery.verifiedPosition).toBe(9)

    expect(errorCode(await store.saveAcceptedRecovery(loaded, undefined as never))).toBe('APPROVAL_REQUIRED')
    expect(errorCode(await store.saveAcceptedRecovery(loaded, { acceptHistoryLoss: true, verifiedPosition: 3 }))).toBe('APPROVAL_MISMATCH')
    const saved = value(await store.saveAcceptedRecovery(loaded, { acceptHistoryLoss: true, verifiedPosition: 9 }, { id: 'recovered' }))
    expect(saved).toMatchObject({ id: 'recovered', eventCount: 9, recoveredFromRecordId: 'damaged' })
    expect(value(await store.getRecord('recovered')).recoveredFrom).toEqual({ recordId: 'damaged', revision: 1, status: 'PARTIAL_RECOVERY_AVAILABLE', verifiedPosition: 9, unverifiedEvents: N - 9 })

    const recovered = value(await store.load('recovered'))
    expect(recovered.status).toBe('HEALTHY')
    expect(recovered.engine!.log).toEqual(engine.log.slice(0, 9))
    expect(recovered.engine!.state).toEqual(states[9])
    // The damaged original is still there, unchanged.
    expect(value(await store.getRecord('damaged'))).toEqual(damaged)
    expect(value(await store.load('damaged')).status).toBe('PARTIAL_RECOVERY_AVAILABLE')
    expect(errorCode(await store.saveAcceptedRecovery(recovered, { acceptHistoryLoss: true, verifiedPosition: 9 }))).toBe('NOT_PARTIAL')
  })

  it('reports truncated logs and unrecoverable initial states without resuming', async () => {
    const truncated = await withDamagedRecord('TRUNCATED', 12)
    expect(value(await truncated.store.load('damaged'))).toMatchObject({ status: 'PARTIAL_RECOVERY_AVAILABLE', engine: null })
    const fatal = await withDamagedRecord('INITIAL_STATE', 0)
    expect(value(await fatal.store.load('damaged'))).toMatchObject({ status: 'UNRECOVERABLE', engine: null })
  })

  it('reports structurally invalid and unsupported stored records without changing them', async () => {
    const factory = new IDBFactory()
    const store = await openStore(factory)
    value(await store.save(new NavigationEngine(), { id: 'odd' }))
    const record = value(await store.getRecord('odd'))
    await plant(factory, { ...record, extra: 'unexpected' })
    expect(errorCode(await store.load('odd'))).toBe('INVALID_RECORD')
    await plant(factory, { ...record, storageVersion: 2 })
    expect(errorCode(await store.load('odd'))).toBe('UNSUPPORTED_RECORD_VERSION')
    expect(errorCode(await store.rename('odd', 'x', { expectedRevision: 1 }))).toBe('UNSUPPORTED_RECORD_VERSION')
    const db = await rawDb(factory)
    expect((await db.get('sessions', 'odd')).storageVersion).toBe(2)
    db.close()
  })
})

describe('export and import', () => {
  async function populated() {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 'root', label: 'Root' }))
    const alt = forkSession(engine, { position: 13, id: 'alt' })
    if (!alt.ok) throw new Error('fork')
    alt.alternative.dispatch({ type: 'VISIT', url: 'https://alt.test/' })
    value(await store.save(alt.alternative, { id: 'child', parentRecordId: 'root' }))
    return { store, engine, alternative: alt.alternative }
  }

  function documentOf(json: string): ExportDocument & { records: (StoredSessionRecord & Record<string, unknown>)[] } {
    return JSON.parse(json) as ExportDocument & { records: (StoredSessionRecord & Record<string, unknown>)[] }
  }

  it('round-trips normal and alternative sessions into a fresh database', async () => {
    const { store, engine, alternative } = await populated()
    const json = serializeExport(value(await store.exportRecords()))
    const target = await openStore()
    const summary = value(await target.importRecords(json))
    expect(summary.imported.map((m) => m.id)).toEqual(['child', 'root'])
    expect(value(await target.load('root')).engine!.log).toEqual(engine.log)
    const child = value(await target.load('child'))
    expect(child).toMatchObject({ provenance: 'VERIFIED' })
    expect(child.alternative!.lineage).toEqual(alternative.lineage)
    expect(value(await target.getRecord('root'))).toEqual(value(await store.getRecord('root')))
  })

  it('never overwrites existing records, and can import under new IDs', async () => {
    const { store } = await populated()
    const json = serializeExport(value(await store.exportRecords()))
    const before = value(await store.list())
    expect(errorCode(await store.importRecords(json))).toBe('IMPORT_CONFLICT')
    expect(value(await store.list())).toEqual(before)
    const summary = value(await store.importRecords(json, { idPolicy: 'GENERATE' }))
    const newChild = summary.idMap.child!
    expect(value(await store.getRecord(newChild)).parentRecordId).toBe(summary.idMap.root)
    expect(value(await store.load(newChild)).provenance).toBe('VERIFIED')
  })

  it('rejects malformed, oversized and unsupported input, leaving the database unchanged', async () => {
    const { store } = await populated()
    const json = serializeExport(value(await store.exportRecords()))
    const target = await openStore(new IDBFactory(), { limits: { maxImportCharacters: json.length + 1000, maxRecordsPerImport: 2 } })
    const edit = (change: (doc: ReturnType<typeof documentOf>) => void) => {
      const doc = documentOf(json)
      change(doc)
      return JSON.stringify(doc)
    }
    const cases: [string, string][] = [
      ['{not json', 'INVALID_JSON'],
      [json + ' '.repeat(2000), 'INPUT_TOO_LARGE'],
      [edit((d) => { (d as { format: string }).format = 'other' }), 'INVALID_DOCUMENT'],
      [edit((d) => { (d as { exportVersion: number }).exportVersion = 2 }), 'UNSUPPORTED_EXPORT_VERSION'],
      [edit((d) => { (d as unknown as Record<string, unknown>).extra = 1 }), 'INVALID_DOCUMENT'],
      [edit((d) => { d.records[0]!.unexpected = true }), 'INVALID_RECORD'],
      [edit((d) => { (d.records[0] as { storageVersion: number }).storageVersion = 3 }), 'UNSUPPORTED_RECORD_VERSION'],
      [edit((d) => { d.records[1]!.id = d.records[0]!.id }), 'DUPLICATE_ID'],
      [edit((d) => { (d.records[0]!.lineage as { depth: number }).depth = 9 }), 'INVALID_RECORD'],
      [edit((d) => { (d.records[1]!.session.events[3] as { eventDigest: string }).eventDigest = '0000000000000000' }), 'SESSION_UNVERIFIED'],
      [edit((d) => { d.records[1]!.session.events.pop(); d.records[1]!.session.eventCount-- }), 'SESSION_UNVERIFIED'],
      [edit((d) => { d.records[1]!.session.initialState.activeTabId = 'tab-99' }), 'SESSION_UNVERIFIED'],
      [edit((d) => { d.records.push({} as never) }), 'LIMIT_EXCEEDED'], // the count is checked before records are parsed
    ]
    for (const [input, code] of cases) {
      expect([code, errorCode(await target.importRecords(input))]).toEqual([code, code])
      expect(value(await target.list())).toEqual([])
    }
  })

  it('does not accept partial recovery during import', async () => {
    const { store } = await populated()
    const doc = documentOf(serializeExport(value(await store.exportRecords(['root']))))
    doc.records[0]!.session = injectSessionFault(doc.records[0]!.session, 'OUTCOME', 5).session
    const result = await (await openStore()).importRecords(JSON.stringify(doc))
    expect(errorCode(result)).toBe('SESSION_UNVERIFIED')
  })
})

describe('isolation', () => {
  it('returns independent copies and independent engines', async () => {
    const store = await openStore()
    const { engine } = recordScript()
    value(await store.save(engine, { id: 's' }))
    const record = value(await store.getRecord('s'))
    ;(record as { label: string | null }).label = 'mutated'
    expect(value(await store.getRecord('s')).label).toBeNull()
    const a = value(await store.load('s')).engine!
    const b = value(await store.load('s')).engine!
    a.dispatch({ type: 'VISIT', url: 'https://a-only.test/' })
    expect(b.log).toHaveLength(N)
    expect(engine.log).toHaveLength(N)
  })
})
