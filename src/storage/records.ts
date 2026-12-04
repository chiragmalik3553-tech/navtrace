/**
 * Storage record construction and validation. Pure: no IndexedDB access.
 * Stored and imported records are treated as untrusted until checked here
 * (structure) and by the replay/recovery engine (content).
 */
import { canonicalJson } from '../engine/digest'
import type { NavigationEngine } from '../engine/engine'
import { resumeSession } from '../engine/recovery'
import { captureSession, engineTimeline, isJsonData } from '../engine/replay'
import { AlternativeSession, openAlternativeSession, validateLineage } from '../engine/whatIf'
import type {
  RecoveredFrom,
  StorageError,
  StorageLimits,
  StoredSessionKind,
  StoredSessionMetadata,
  StoredSessionRecord,
} from '../types/storage'
import type { ReplaySession } from '../types/replay'
import type { ForkLineage } from '../types/whatIf'

export const STORED_RECORD_FORMAT = 'navtrace.stored-session'
export const STORAGE_VERSION = 1

export const DEFAULT_LIMITS: StorageLimits = Object.freeze({
  maxImportCharacters: 32 * 1024 * 1024,
  maxRecordsPerImport: 500,
  maxEventsPerSession: 100_000,
  maxLabelLength: 200,
})

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const RECORD_KEYS = ['format', 'storageVersion', 'id', 'kind', 'label', 'revision', 'parentRecordId', 'createdAt', 'updatedAt', 'recoveredFrom', 'session', 'lineage']
const SESSION_KEYS = ['format', 'formatVersion', 'semanticsVersion', 'initialState', 'initialStateDigest', 'eventCount', 'finalEventDigest', 'events']
const RECOVERED_KEYS = ['recordId', 'revision', 'status', 'verifiedPosition', 'unverifiedEvents']
const RECOVERY_STATUSES = ['HEALTHY', 'FULLY_RECOVERED', 'PARTIAL_RECOVERY_AVAILABLE', 'UNRECOVERABLE']
const MAX_TIMESTAMP = 64

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveLimits(limits: Partial<StorageLimits> = {}): StorageLimits {
  const resolved = { ...DEFAULT_LIMITS, ...limits }
  for (const [key, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`limit ${key} must be a positive integer`)
  }
  return resolved
}

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

export function labelProblem(label: unknown, limits: StorageLimits): string | null {
  if (label === null) return null
  if (typeof label !== 'string') return 'label must be a string or null'
  if (label.length > limits.maxLabelLength) return `label exceeds ${limits.maxLabelLength} characters`
  return null
}

/** Independent, JSON-only copy (drops frozen references and anything JSON cannot hold). */
export function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function exactKeys(value: Record<string, unknown>, keys: string[], path: string): string[] {
  const problems: string[] = []
  for (const key of Object.keys(value)) if (!keys.includes(key)) problems.push(`${path}: unexpected property "${key}"`)
  for (const key of keys) if (!Object.hasOwn(value, key)) problems.push(`${path}: missing property "${key}"`)
  return problems
}

export type RecordCheck =
  | { ok: true; record: StoredSessionRecord }
  | { ok: false; code: 'INVALID_RECORD' | 'UNSUPPORTED_RECORD_VERSION'; problems: string[] }

/**
 * Strict structural check of an untrusted stored or imported record:
 * exact property sets, types, versions, limits and lineage consistency.
 * Session content (states and events) is verified separately by replay.
 */
export function checkStoredRecord(value: unknown, limits: StorageLimits): RecordCheck {
  const invalid = (problems: string[]): RecordCheck => ({ ok: false, code: 'INVALID_RECORD', problems })
  if (!isRecord(value)) return invalid(['record is not an object'])
  if (value.format !== STORED_RECORD_FORMAT) return invalid([`record format is not ${STORED_RECORD_FORMAT}`])
  if (value.storageVersion !== STORAGE_VERSION) {
    return { ok: false, code: 'UNSUPPORTED_RECORD_VERSION', problems: [`storageVersion ${String(value.storageVersion)} is not supported (expected ${STORAGE_VERSION})`] }
  }
  if (!isJsonData(value)) return invalid(['record is not plain JSON data (or is nested too deeply)'])

  const problems = exactKeys(value, RECORD_KEYS, 'record')
  if (!isValidId(value.id)) problems.push('record: id is not a valid storage ID')
  if (value.kind !== 'NORMAL' && value.kind !== 'ALTERNATIVE') problems.push('record: kind must be NORMAL or ALTERNATIVE')
  const label = labelProblem(value.label, limits)
  if (label) problems.push(`record: ${label}`)
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) problems.push('record: revision must be a positive integer')
  if (value.parentRecordId !== null && !isValidId(value.parentRecordId)) problems.push('record: parentRecordId is not a valid storage ID')
  for (const key of ['createdAt', 'updatedAt']) {
    const stamp = value[key]
    if (stamp !== null && !(typeof stamp === 'string' && stamp.length <= MAX_TIMESTAMP)) problems.push(`record: ${key} must be a short string or null`)
  }
  const recovered = value.recoveredFrom
  if (recovered !== null) {
    if (!isRecord(recovered)) problems.push('record: recoveredFrom must be an object or null')
    else {
      problems.push(...exactKeys(recovered, RECOVERED_KEYS, 'recoveredFrom'))
      if (!isValidId(recovered.recordId)) problems.push('recoveredFrom: recordId is invalid')
      if (!RECOVERY_STATUSES.includes(recovered.status as string)) problems.push('recoveredFrom: status is invalid')
      for (const key of ['revision', 'verifiedPosition', 'unverifiedEvents']) {
        if (!Number.isSafeInteger(recovered[key]) || (recovered[key] as number) < 0) problems.push(`recoveredFrom: ${key} must be a non-negative integer`)
      }
    }
  }

  const session = value.session
  if (!isRecord(session)) problems.push('record: session must be an object')
  else {
    problems.push(...exactKeys(session, SESSION_KEYS, 'session'))
    if (!Array.isArray(session.events)) problems.push('session: events must be an array')
    else if (session.events.length > limits.maxEventsPerSession) problems.push(`session: more than ${limits.maxEventsPerSession} events`)
  }

  if (value.kind === 'NORMAL' && value.lineage !== null) problems.push('record: NORMAL records must not have lineage')
  if (value.kind === 'ALTERNATIVE') {
    const lineageProblems = validateLineage(value.lineage)
    problems.push(...lineageProblems.map((p) => `lineage: ${p}`))
    if (lineageProblems.length === 0 && isRecord(session) && (value.lineage as ForkLineage).forkStateDigest !== session.initialStateDigest) {
      problems.push('lineage: forkStateDigest does not match the session initial state digest')
    }
  }
  return problems.length > 0 ? invalid(problems) : { ok: true, record: value as unknown as StoredSessionRecord }
}

export function metadataOf(record: StoredSessionRecord): StoredSessionMetadata {
  const lineage = record.lineage
  return {
    storageVersion: STORAGE_VERSION,
    id: record.id,
    kind: record.kind,
    label: record.label,
    revision: record.revision,
    parentRecordId: record.parentRecordId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    recoveredFromRecordId: record.recoveredFrom?.recordId ?? null,
    eventCount: record.session.eventCount,
    initialStateDigest: record.session.initialStateDigest,
    finalEventDigest: record.session.finalEventDigest,
    lineage: lineage ? { id: lineage.id, depth: lineage.depth, fingerprint: lineage.fingerprint } : null,
  }
}

export type SessionSource = NavigationEngine | AlternativeSession

/** The parts of a record taken from a live session: an independent JSON copy, verified by replay. */
export interface CapturedContent {
  kind: StoredSessionKind
  session: ReplaySession
  lineage: ForkLineage | null
}

/**
 * Captures a live engine or alternative with the established capture APIs,
 * verifies the capture by replay, and returns an independent JSON copy.
 * The live session is only read. Verification goes through engineTimeline,
 * so saving the same engine again after more commands replays only the new
 * events (the identical earlier prefix was already verified).
 */
export function captureContent(source: SessionSource): { ok: true; content: CapturedContent } | { ok: false; error: StorageError } {
  const alternative = source instanceof AlternativeSession ? source : null
  const engine = alternative ? alternative.engine : (source as NavigationEngine)
  const session = captureSession(engine)
  const verified = engineTimeline(engine).verify()
  if (!verified.ok) {
    return { ok: false, error: { code: 'SESSION_UNVERIFIED', message: `the captured session does not verify: ${verified.failure.message}`, details: verified.failure } }
  }
  return {
    ok: true,
    content: copyJson({ kind: alternative ? 'ALTERNATIVE' : 'NORMAL', session, lineage: alternative ? alternative.lineage : null }),
  }
}

export function buildRecord(
  content: CapturedContent,
  fields: { id: string; label: string | null; revision: number; parentRecordId: string | null; createdAt: string | null; updatedAt: string | null; recoveredFrom: RecoveredFrom | null },
): StoredSessionRecord {
  return {
    format: STORED_RECORD_FORMAT,
    storageVersion: STORAGE_VERSION,
    id: fields.id,
    kind: content.kind,
    label: fields.label,
    revision: fields.revision,
    parentRecordId: fields.parentRecordId,
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    recoveredFrom: fields.recoveredFrom,
    session: content.session,
    lineage: content.lineage,
  }
}

/**
 * True when `next` continues `stored`: same kind and lineage, identical
 * initial state, and the stored events are an exact prefix of the new ones
 * (compared by content, not only by digest).
 */
export function isContinuation(stored: StoredSessionRecord, next: CapturedContent): boolean {
  if (stored.kind !== next.kind) return false
  if (canonicalJson(stored.lineage) !== canonicalJson(next.lineage)) return false
  const a = stored.session
  const b = next.session
  if (a.initialStateDigest !== b.initialStateDigest || canonicalJson(a.initialState) !== canonicalJson(b.initialState)) return false
  if (b.events.length < a.events.length) return false
  return canonicalJson(a.events) === canonicalJson(b.events.slice(0, a.events.length))
}

/**
 * Verifies an untrusted record's session content (full replay and, for
 * alternatives, lineage consistency) and returns its canonical form, as
 * re-captured from the resumed engine. Partial or unrecoverable sessions
 * are refused: no recovery is accepted implicitly.
 */
export function verifyRecordContent(record: StoredSessionRecord): { ok: true; content: CapturedContent } | { ok: false; error: StorageError } {
  if (record.kind === 'NORMAL') {
    const resumed = resumeSession(record.session)
    if (!resumed.ok) {
      return { ok: false, error: { code: 'SESSION_UNVERIFIED', recordId: record.id, message: `session is ${resumed.recovery.status}: ${resumed.recovery.report.failure?.message ?? ''}`, details: resumed.recovery.report } }
    }
    return { ok: true, content: copyJson({ kind: 'NORMAL', session: captureSession(resumed.engine), lineage: null }) }
  }
  const opened = openAlternativeSession({ format: 'navtrace.alternative-session', formatVersion: 1, lineage: record.lineage, session: record.session })
  if (!opened.ok) {
    return { ok: false, error: { code: 'SESSION_UNVERIFIED', recordId: record.id, message: `alternative session cannot be opened (${opened.code}): ${opened.message}`, details: opened.recovery?.report ?? opened.problems } }
  }
  const captured = opened.alternative.capture()
  return { ok: true, content: copyJson({ kind: 'ALTERNATIVE', session: captured.session, lineage: captured.lineage }) }
}
