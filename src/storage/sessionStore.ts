/**
 * Local IndexedDB persistence for NavTrace sessions (via `idb`).
 *
 * All IndexedDB access lives here; the navigation, replay, recovery and
 * what-if engines know nothing about storage. Expensive work (capture,
 * replay verification, recovery, import verification) always happens
 * outside transactions; write transactions only re-read the revision they
 * depend on and then write, awaiting nothing but IndexedDB requests.
 *
 * Schema (database version 1):
 *   sessions  keyPath 'id'  StoredSessionRecord   full record
 *   metadata  keyPath 'id'  StoredSessionMetadata listing entry
 * A record and its metadata are always written or deleted in one
 * readwrite transaction over both stores.
 */
import { type DBSchema, type IDBPDatabase, type IDBPTransaction, wrap } from 'idb'
import { NavigationEngine } from '../engine/engine'
import { RecoveryError, acceptPartialRecovery, diagnoseSession, resumeRecovered } from '../engine/recovery'
import { ReplayTimeline, captureSession } from '../engine/replay'
import { AlternativeSession, openAlternativeSession, verifyForkProvenance } from '../engine/whatIf'
import type { PartialRecoveryApproval } from '../types/recovery'
import type {
  ExportDocument,
  ImportSummary,
  LoadedSession,
  ProvenanceStatus,
  RecoveredFrom,
  StorageError,
  StorageErrorCode,
  StorageLimits,
  StorageResult,
  StoredSessionMetadata,
  StoredSessionRecord,
} from '../types/storage'
import type { ForkLineage } from '../types/whatIf'
import { buildExportDocument, parseImportDocument } from './exchange'
import {
  type CapturedContent,
  type SessionSource,
  buildRecord,
  captureContent,
  checkStoredRecord,
  copyJson,
  isContinuation,
  isValidId,
  labelProblem,
  metadataOf,
  resolveLimits,
} from './records'

export const DATABASE_NAME = 'navtrace'
/** IndexedDB schema version of this storage layer. */
export const DATABASE_VERSION = 1
const SESSIONS = 'sessions'
const METADATA = 'metadata'

interface NavTraceSchema extends DBSchema {
  sessions: { key: string; value: StoredSessionRecord }
  metadata: { key: string; value: StoredSessionMetadata }
}

type Database = IDBPDatabase<NavTraceSchema>
type WriteTransaction = IDBPTransaction<NavTraceSchema, ('sessions' | 'metadata')[], 'readwrite'>

export interface SessionStoreOptions {
  /** Database name (default 'navtrace'). */
  name?: string
  /** IndexedDB factory (default: the global indexedDB). Tests pass an isolated factory. */
  indexedDB?: IDBFactory
  /** Storage ID generator (default: crypto.randomUUID). Runs in the storage layer, never in the engine. */
  generateId?: () => string
  /** Timestamp source for createdAt/updatedAt (default: ISO time now); null disables timestamps. */
  now?: (() => string) | null
  limits?: Partial<StorageLimits>
}

const ok = <T>(value: T): StorageResult<T> => ({ ok: true, value })
const fail = <T>(code: StorageErrorCode, message: string, extra: Partial<StorageError> = {}): StorageResult<T> => ({ ok: false, error: { code, message, ...extra } })

/** Maps IndexedDB / DOM exceptions to storage error codes. */
export function classifyStorageError(error: unknown): StorageError {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'QuotaExceededError') return { code: 'QUOTA_EXCEEDED', message: `storage quota exceeded: ${message}` }
  if (name === 'VersionError') return { code: 'UNSUPPORTED_STORAGE_VERSION', message: `the database was created by a newer schema: ${message}` }
  if (name === 'InvalidStateError' || name === 'TransactionInactiveError' || name === 'AbortError') {
    return { code: 'TRANSACTION_FAILED', message: `transaction failed: ${message}` }
  }
  return { code: 'STORAGE_FAILURE', message: `storage operation failed: ${message}` }
}

/**
 * Opens (creating or upgrading if needed) the NavTrace database. Returns
 * STORAGE_UNAVAILABLE without IndexedDB and UNSUPPORTED_STORAGE_VERSION if
 * the database was created by a newer schema.
 */
export async function openSessionStore(options: SessionStoreOptions = {}): Promise<StorageResult<SessionStore>> {
  let limits: StorageLimits
  try {
    limits = resolveLimits(options.limits)
  } catch (error) {
    return fail('INVALID_OPTIONS', error instanceof Error ? error.message : String(error))
  }
  const factory = options.indexedDB ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB
  if (!factory) return fail('STORAGE_UNAVAILABLE', 'IndexedDB is not available in this environment')
  const generateId = options.generateId ?? (() => globalThis.crypto.randomUUID())
  if (options.generateId === undefined && typeof globalThis.crypto?.randomUUID !== 'function') {
    return fail('INVALID_OPTIONS', 'crypto.randomUUID is unavailable; pass generateId')
  }
  const now = options.now === undefined ? () => new Date().toISOString() : options.now
  try {
    const request = factory.open(options.name ?? DATABASE_NAME, DATABASE_VERSION)
    request.addEventListener('upgradeneeded', (event) => {
      const db = request.result
      if (event.oldVersion < 1) {
        db.createObjectStore(SESSIONS, { keyPath: 'id' })
        db.createObjectStore(METADATA, { keyPath: 'id' })
      }
    })
    const db = (await wrap(request)) as Database | undefined
    if (!db) return fail('STORAGE_UNAVAILABLE', 'the database could not be opened')
    // Let a newer schema (e.g. another tab) upgrade instead of being blocked by this connection.
    db.addEventListener('versionchange', () => db.close())
    return ok(new SessionStore(OPEN_TOKEN, db, { generateId, now, limits }))
  } catch (error) {
    return { ok: false, error: classifyStorageError(error) }
  }
}

const OPEN_TOKEN = Symbol('SessionStore')

export class SessionStore {
  readonly #db: Database
  readonly #generateId: () => string
  readonly #now: (() => string) | null
  readonly #limits: StorageLimits

  constructor(token: symbol, db: Database, options: { generateId: () => string; now: (() => string) | null; limits: StorageLimits }) {
    if (token !== OPEN_TOKEN) throw new TypeError('use openSessionStore')
    this.#db = db
    this.#generateId = options.generateId
    this.#now = options.now
    this.#limits = options.limits
  }

  get limits(): StorageLimits {
    return this.#limits
  }

  close(): void {
    this.#db.close()
  }

  #timestamp(): string | null {
    return this.#now ? this.#now() : null
  }

  /** Runs `body` in one readwrite transaction over both stores; aborts (writing nothing) if it returns an error. */
  async #write<T>(body: (tx: WriteTransaction) => Promise<StorageResult<T>>): Promise<StorageResult<T>> {
    let tx: WriteTransaction
    try {
      tx = this.#db.transaction([SESSIONS, METADATA], 'readwrite')
    } catch (error) {
      return { ok: false, error: classifyStorageError(error) }
    }
    try {
      const result = await body(tx)
      if (!result.ok) {
        tx.abort()
        await tx.done.catch(() => undefined)
        return result
      }
      await tx.done
      return result
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // already finished or aborted
      }
      await tx.done.catch(() => undefined)
      return { ok: false, error: classifyStorageError(error) }
    }
  }

  async #read<T>(body: (db: Database) => Promise<T>): Promise<StorageResult<T>> {
    try {
      return ok(await body(this.#db))
    } catch (error) {
      return { ok: false, error: classifyStorageError(error) }
    }
  }

  /** Reads and structurally checks a stored record. Damaged records are reported, never modified. */
  async #readRecord(id: string): Promise<StorageResult<StoredSessionRecord>> {
    const read = await this.#read((db) => db.get(SESSIONS, id))
    if (!read.ok) return read
    if (read.value === undefined) return fail('NOT_FOUND', `no session with ID ${id}`, { recordId: id })
    const checked = checkStoredRecord(read.value, this.#limits)
    if (!checked.ok) return fail(checked.code, `stored record ${id} is not usable: ${checked.problems.join('; ')}`, { recordId: id, details: checked.problems })
    return ok(checked.record)
  }

  // -------------------------------------------------------------------------
  // Create, update, replace, rename, delete
  // -------------------------------------------------------------------------

  /**
   * Saves a live engine or alternative session as a new record. The session
   * is captured and verified before the transaction; the live session is
   * only read. Fails with ALREADY_EXISTS rather than overwriting, and with
   * PARENT_NOT_FOUND if a given parentRecordId does not exist.
   */
  async save(source: SessionSource, options: { id?: string; label?: string | null; parentRecordId?: string | null } = {}): Promise<StorageResult<StoredSessionMetadata>> {
    if (!(source instanceof NavigationEngine) && !(source instanceof AlternativeSession)) {
      return fail('INVALID_OPTIONS', 'source must be a NavigationEngine or an AlternativeSession')
    }
    const captured = captureContent(source)
    if (!captured.ok) return { ok: false, error: captured.error }
    return this.#create(captured.content, { ...options, recoveredFrom: null })
  }

  async #create(
    content: CapturedContent,
    options: { id?: string; label?: string | null; parentRecordId?: string | null; recoveredFrom: RecoveredFrom | null },
  ): Promise<StorageResult<StoredSessionMetadata>> {
    const id = options.id ?? this.#generateId()
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    const label = options.label ?? null
    const labelIssue = labelProblem(label, this.#limits)
    if (labelIssue) return fail('INVALID_LABEL', labelIssue)
    const parentRecordId = options.parentRecordId ?? null
    if (parentRecordId !== null && !isValidId(parentRecordId)) return fail('INVALID_ID', 'invalid parentRecordId')
    if (content.session.events.length > this.#limits.maxEventsPerSession) {
      return fail('LIMIT_EXCEEDED', `the session has more than ${this.#limits.maxEventsPerSession} events`)
    }
    const stamp = this.#timestamp()
    const record = buildRecord(content, { id, label, revision: 1, parentRecordId, createdAt: stamp, updatedAt: stamp, recoveredFrom: options.recoveredFrom })
    const metadata = metadataOf(record)
    return this.#write(async (tx) => {
      if ((await tx.objectStore(METADATA).getKey(id)) !== undefined) return fail('ALREADY_EXISTS', `a session with ID ${id} already exists`, { recordId: id })
      if (parentRecordId !== null && (await tx.objectStore(METADATA).getKey(parentRecordId)) === undefined) {
        return fail('PARENT_NOT_FOUND', `parent record ${parentRecordId} does not exist`, { recordId: parentRecordId })
      }
      await tx.objectStore(SESSIONS).put(record)
      await tx.objectStore(METADATA).put(metadata)
      return ok(metadata)
    })
  }

  /**
   * Saves a newer state of the same session. The new capture must continue
   * the stored one (same initial state and lineage; stored events are an
   * exact prefix), otherwise UNRELATED_SESSION. The revision must still be
   * `expectedRevision` when the write commits, otherwise REVISION_CONFLICT.
   */
  async update(id: string, source: SessionSource, options: { expectedRevision: number }): Promise<StorageResult<StoredSessionMetadata>> {
    return this.#overwrite(id, source, options.expectedRevision, true, undefined)
  }

  /**
   * Explicitly replaces a record with a different session (destructive).
   * Requires the current revision. Use this, or delete, to deal with a
   * damaged record; nothing replaces records implicitly.
   */
  async replace(id: string, source: SessionSource, options: { expectedRevision: number; label?: string | null }): Promise<StorageResult<StoredSessionMetadata>> {
    return this.#overwrite(id, source, options.expectedRevision, false, options.label)
  }

  async #overwrite(id: string, source: SessionSource, expectedRevision: number, requireContinuation: boolean, label: string | null | undefined): Promise<StorageResult<StoredSessionMetadata>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    if (!Number.isSafeInteger(expectedRevision)) return fail('INVALID_OPTIONS', 'expectedRevision must be an integer')
    if (label !== undefined) {
      const issue = labelProblem(label, this.#limits)
      if (issue) return fail('INVALID_LABEL', issue)
    }
    const captured = captureContent(source)
    if (!captured.ok) return { ok: false, error: captured.error }

    // Outside any write transaction: read the current record and decide.
    const raw = await this.#read((db) => db.get(SESSIONS, id))
    if (!raw.ok) return raw
    if (raw.value === undefined) return fail('NOT_FOUND', `no session with ID ${id}`, { recordId: id })
    if (raw.value.revision !== expectedRevision) {
      return fail('REVISION_CONFLICT', `revision is ${String(raw.value.revision)}, expected ${expectedRevision}`, { recordId: id })
    }
    let previous: StoredSessionRecord | null = null
    if (requireContinuation) {
      const checked = checkStoredRecord(raw.value, this.#limits)
      if (!checked.ok) return fail(checked.code, `stored record ${id} is damaged; use replace or delete explicitly`, { recordId: id, details: checked.problems })
      if (!isContinuation(checked.record, captured.content)) {
        return fail('UNRELATED_SESSION', 'the session does not continue the stored session; use replace to overwrite explicitly', { recordId: id })
      }
      previous = checked.record
    }
    const base = previous ?? (raw.value as StoredSessionRecord)
    const record = buildRecord(captured.content, {
      id,
      label: label !== undefined ? label : (typeof base.label === 'string' ? base.label : null),
      revision: expectedRevision + 1,
      parentRecordId: requireContinuation ? base.parentRecordId : null,
      createdAt: typeof base.createdAt === 'string' ? base.createdAt : null,
      updatedAt: this.#timestamp(),
      recoveredFrom: requireContinuation ? base.recoveredFrom : null,
    })
    const metadata = metadataOf(record)
    return this.#write(async (tx) => {
      // Recheck inside the write transaction: nothing may have changed since the read above.
      const current = await tx.objectStore(METADATA).get(id)
      const currentRecord = current ? null : await tx.objectStore(SESSIONS).get(id)
      const revision = current?.revision ?? currentRecord?.revision
      if (revision === undefined) return fail('NOT_FOUND', `session ${id} was deleted concurrently`, { recordId: id })
      if (revision !== expectedRevision) return fail('REVISION_CONFLICT', `revision is ${revision}, expected ${expectedRevision}`, { recordId: id })
      await tx.objectStore(SESSIONS).put(record)
      await tx.objectStore(METADATA).put(metadata)
      return ok(metadata)
    })
  }

  /** Changes a record's label (revision + 1). */
  async rename(id: string, label: string | null, options: { expectedRevision: number }): Promise<StorageResult<StoredSessionMetadata>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    const issue = labelProblem(label, this.#limits)
    if (issue) return fail('INVALID_LABEL', issue)
    const stamp = this.#timestamp()
    return this.#write(async (tx) => {
      const stored = await tx.objectStore(SESSIONS).get(id)
      if (stored === undefined) return fail('NOT_FOUND', `no session with ID ${id}`, { recordId: id })
      const checked = checkStoredRecord(stored, this.#limits)
      if (!checked.ok) return fail(checked.code, `stored record ${id} is damaged; it was not changed`, { recordId: id, details: checked.problems })
      if (checked.record.revision !== options.expectedRevision) {
        return fail('REVISION_CONFLICT', `revision is ${checked.record.revision}, expected ${options.expectedRevision}`, { recordId: id })
      }
      const record = { ...checked.record, label, revision: checked.record.revision + 1, updatedAt: stamp }
      const metadata = metadataOf(record)
      await tx.objectStore(SESSIONS).put(record)
      await tx.objectStore(METADATA).put(metadata)
      return ok(metadata)
    })
  }

  /**
   * Deletes a record and its metadata. Alternatives that reference it are
   * NOT deleted; their provenance becomes PARENT_UNAVAILABLE. With
   * `expectedRevision`, fails on a concurrent change. Application-level
   * deletion is not forensic erasure.
   */
  async delete(id: string, options: { expectedRevision?: number } = {}): Promise<StorageResult<{ id: string }>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    return this.#write(async (tx) => {
      const metadata = await tx.objectStore(METADATA).get(id)
      const record = metadata ? undefined : await tx.objectStore(SESSIONS).get(id)
      if (!metadata && record === undefined) return fail('NOT_FOUND', `no session with ID ${id}`, { recordId: id })
      const revision = metadata?.revision ?? record?.revision
      if (options.expectedRevision !== undefined && revision !== options.expectedRevision) {
        return fail('REVISION_CONFLICT', `revision is ${String(revision)}, expected ${options.expectedRevision}`, { recordId: id })
      }
      await tx.objectStore(SESSIONS).delete(id)
      await tx.objectStore(METADATA).delete(id)
      return ok({ id })
    })
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  async exists(id: string): Promise<StorageResult<boolean>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    return this.#read(async (db) => (await db.getKey(SESSIONS, id)) !== undefined)
  }

  /** Metadata of every stored record, sorted by ID. Reads only the metadata store; nothing is replayed. */
  async list(): Promise<StorageResult<StoredSessionMetadata[]>> {
    const read = await this.#read((db) => db.getAll(METADATA))
    if (!read.ok) return read
    return ok(read.value.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
  }

  /** The stored record (an independent copy), after structural checks. */
  async getRecord(id: string): Promise<StorageResult<StoredSessionRecord>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    return this.#readRecord(id)
  }

  /**
   * Loads and verifies a stored session through the recovery engine.
   * HEALTHY / FULLY_RECOVERED records come back as a live engine (or
   * alternative) with their original history, counters and digest chain;
   * the next command continues the stored event sequence.
   * PARTIAL_RECOVERY_AVAILABLE / UNRECOVERABLE records come back with no
   * engine and the recovery report: nothing is resumed and the stored
   * record is not modified. For alternatives, provenance is verified
   * against the stored parent record when it exists.
   */
  async load(id: string, options: { currentState?: unknown } = {}): Promise<StorageResult<LoadedSession>> {
    if (!isValidId(id)) return fail('INVALID_ID', `invalid storage ID ${JSON.stringify(id)}`)
    const read = await this.#read(async (db) => {
      const tx = db.transaction(SESSIONS, 'readonly')
      const record = await tx.store.get(id)
      const parentId = record && typeof record.parentRecordId === 'string' ? record.parentRecordId : null
      const parent = parentId ? await tx.store.get(parentId) : undefined
      await tx.done
      return { record, parent }
    })
    if (!read.ok) return read
    if (read.value.record === undefined) return fail('NOT_FOUND', `no session with ID ${id}`, { recordId: id })
    const checked = checkStoredRecord(read.value.record, this.#limits)
    if (!checked.ok) return fail(checked.code, `stored record ${id} is not usable: ${checked.problems.join('; ')}`, { recordId: id, details: checked.problems })
    const record = checked.record
    const metadata = metadataOf(record)
    const snapshot = Object.hasOwn(options, 'currentState') ? { currentState: options.currentState } : {}

    if (record.kind === 'NORMAL') {
      const recovery = diagnoseSession(record.session, snapshot)
      const resumable = recovery.status === 'HEALTHY' || recovery.status === 'FULLY_RECOVERED'
      return ok(Object.freeze({
        metadata,
        status: recovery.status,
        recovery,
        engine: resumable ? resumeRecovered(recovery) : null,
        alternative: null,
        lineage: null,
        provenance: 'NOT_APPLICABLE' as const,
        provenanceReason: 'normal sessions have no parent',
      }))
    }

    const lineage = record.lineage as ForkLineage
    const opened = openAlternativeSession({ format: 'navtrace.alternative-session', formatVersion: 1, lineage, session: record.session }, snapshot)
    if (!opened.ok) {
      if (opened.code === 'NOT_RECOVERABLE' && opened.recovery) {
        return ok(Object.freeze({ metadata, status: opened.recovery.status, recovery: opened.recovery, engine: null, alternative: null, lineage, provenance: 'NOT_EVALUATED' as const, provenanceReason: 'the session itself could not be resumed, so provenance was not evaluated' }))
      }
      return fail('INVALID_RECORD', `stored alternative ${id} cannot be opened (${opened.code}): ${opened.message}`, { recordId: id })
    }
    const provenance = this.#provenance(opened.alternative, record, read.value.parent)
    return ok(Object.freeze({
      metadata,
      status: opened.recovery.status,
      recovery: opened.recovery,
      engine: null,
      alternative: opened.alternative,
      lineage,
      ...provenance,
    }))
  }

  #provenance(alternative: AlternativeSession, record: StoredSessionRecord, parent: unknown): { provenance: ProvenanceStatus; provenanceReason: string } {
    if (record.parentRecordId === null) return { provenance: 'PARENT_UNAVAILABLE', provenanceReason: 'the record does not reference a stored parent; lineage is internally valid but unverified' }
    if (parent === undefined) return { provenance: 'PARENT_UNAVAILABLE', provenanceReason: `parent record ${record.parentRecordId} no longer exists; lineage is internally valid but unverified` }
    const checked = checkStoredRecord(parent, this.#limits)
    if (!checked.ok) return { provenance: 'PARENT_UNVERIFIABLE', provenanceReason: `parent record is damaged: ${checked.problems[0] ?? ''}` }
    // One verified timeline serves both the full parent verification and the fork-position lookup.
    const timeline = new ReplayTimeline(checked.record.session)
    if (!timeline.verify().ok) return { provenance: 'PARENT_UNVERIFIABLE', provenanceReason: 'the parent session does not verify' }
    const result = verifyForkProvenance(alternative, timeline)
    return result.verified ? { provenance: 'VERIFIED', provenanceReason: result.reason } : { provenance: 'MISMATCH', provenanceReason: result.reason }
  }

  // -------------------------------------------------------------------------
  // Recovery
  // -------------------------------------------------------------------------

  /**
   * Explicitly accepts a PARTIAL_RECOVERY_AVAILABLE load result and saves
   * the verified-prefix continuation as a NEW record that references the
   * original. The damaged original record is left untouched.
   */
  async saveAcceptedRecovery(loaded: LoadedSession, approval: PartialRecoveryApproval, options: { id?: string; label?: string | null } = {}): Promise<StorageResult<StoredSessionMetadata>> {
    if (loaded.status !== 'PARTIAL_RECOVERY_AVAILABLE') return fail('NOT_PARTIAL', `the loaded session is ${loaded.status}, not PARTIAL_RECOVERY_AVAILABLE`)
    let engine: NavigationEngine
    try {
      engine = acceptPartialRecovery(loaded.recovery, approval).engine
    } catch (error) {
      if (error instanceof RecoveryError) {
        const code = error.code === 'APPROVAL_MISMATCH' ? 'APPROVAL_MISMATCH' : error.code === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : 'INVALID_OPTIONS'
        return fail(code, error.message)
      }
      throw error
    }
    const content: CapturedContent = copyJson({
      kind: loaded.metadata.kind,
      session: captureSession(engine),
      lineage: loaded.lineage,
    })
    const recoveredFrom: RecoveredFrom = {
      recordId: loaded.metadata.id,
      revision: loaded.metadata.revision,
      status: loaded.status,
      verifiedPosition: loaded.recovery.verifiedPosition,
      unverifiedEvents: loaded.recovery.unverifiedEvents.length,
    }
    return this.#create(content, { id: options.id, label: options.label ?? loaded.metadata.label, parentRecordId: loaded.metadata.parentRecordId, recoveredFrom })
  }

  // -------------------------------------------------------------------------
  // Export / import
  // -------------------------------------------------------------------------

  /** An independent export document for the given records (default: all), each structurally checked. */
  async exportRecords(ids?: readonly string[]): Promise<StorageResult<ExportDocument>> {
    let targets: readonly string[]
    if (ids === undefined) {
      const listed = await this.list()
      if (!listed.ok) return listed
      targets = listed.value.map((m) => m.id)
    } else targets = ids
    const records: StoredSessionRecord[] = []
    for (const id of targets) {
      const record = await this.getRecord(id)
      if (!record.ok) return record
      records.push(record.value)
    }
    return ok(buildExportDocument(records))
  }

  /**
   * Imports an export document. Everything is parsed and verified before
   * the write transaction; the write is all-or-nothing. idPolicy PRESERVE
   * (default) fails with IMPORT_CONFLICT if any ID exists; GENERATE assigns
   * new IDs and remaps parent references within the import.
   */
  async importRecords(json: string, options: { idPolicy?: 'PRESERVE' | 'GENERATE' } = {}): Promise<StorageResult<ImportSummary>> {
    const policy = options.idPolicy ?? 'PRESERVE'
    if (policy !== 'PRESERVE' && policy !== 'GENERATE') return fail('INVALID_OPTIONS', 'idPolicy must be PRESERVE or GENERATE')
    const parsed = parseImportDocument(json, this.#limits)
    if (!parsed.ok) return parsed
    const idMap: Record<string, string> = {}
    for (const record of parsed.records) idMap[record.id] = policy === 'GENERATE' ? this.#generateId() : record.id
    const records = parsed.records.map((record) => ({
      ...record,
      id: idMap[record.id]!,
      parentRecordId: record.parentRecordId !== null && Object.hasOwn(idMap, record.parentRecordId) ? idMap[record.parentRecordId]! : record.parentRecordId,
    }))
    if (records.some((record) => !isValidId(record.id))) return fail('INVALID_ID', 'the ID generator produced an invalid storage ID')
    return this.#write(async (tx) => {
      const conflicts: string[] = []
      for (const record of records) if ((await tx.objectStore(METADATA).getKey(record.id)) !== undefined) conflicts.push(record.id)
      if (conflicts.length > 0) return fail('IMPORT_CONFLICT', `records already exist: ${conflicts.join(', ')}`, { details: conflicts })
      const imported: StoredSessionMetadata[] = []
      for (const record of records) {
        const metadata = metadataOf(record)
        await tx.objectStore(SESSIONS).put(record)
        await tx.objectStore(METADATA).put(metadata)
        imported.push(metadata)
      }
      return ok({ imported, idMap })
    })
  }
}
