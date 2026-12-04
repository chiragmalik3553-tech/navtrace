/**
 * Self-healing and recovery.
 *
 * Diagnosis reuses existing machinery only: `verifySessionPrefix` (the
 * replay verifier) establishes what history can be trusted, and
 * `validateState` (the structural validator) inspects a supplied
 * current-state snapshot, which is then compared field by field with the
 * verified state. Nothing here repairs a record or a snapshot in place.
 *
 * Resumption uses the public engine API only. Diagnosis verifies the
 * session by dispatching each recorded command into a fresh engine
 * (`new NavigationEngine(verifiedInitialState)` + `dispatchIf`, committing
 * a step only when the produced event matches the recorded one), so the
 * engine it ends with stands exactly at the verified prefix with the
 * identical log, sequence numbers, digest chain, counters and state. The
 * first resumption of a result hands out that engine (no second replay);
 * any later resumption of the same result rebuilds an independent engine by
 * dispatching the verified commands again. No engine is ever handed out
 * twice. Only results produced by `diagnoseSession` (tracked in a
 * module-private WeakMap) can be resumed: copies, edits and hand-made
 * objects are refused, and there is no "verified" flag to set.
 */
import type { BrowserState } from '../types/browser'
import type { NavigationEvent, Violation } from '../types/events'
import type {
  AcceptedPartialRecovery,
  CorruptionKind,
  CurrentStateAssessment,
  FailureScope,
  PartialRecoveryApproval,
  RecoveryFailure,
  RecoveryOption,
  RecoveryReport,
  RecoveryResult,
  RecoveryStatus,
  SessionAssessment,
  UnverifiedEvent,
} from '../types/recovery'
import type { ReplayFailure } from '../types/replay'
import { deepFreeze } from '../utils/helpers'
import { canonicalJson } from './digest'
import { NavigationEngine } from './engine'
import type { HashMap } from './hashMap'
import { isJsonData, verifySessionIntoEngine } from './replay'
import { validateState } from './validator'

export type RecoveryErrorCode =
  | 'NOT_A_RECOVERY_RESULT'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_MISMATCH'
  | 'NOT_PARTIAL'
  | 'UNRECOVERABLE'
  | 'REBUILD_DIVERGED'

/** Thrown when a recovery operation is misused (forged result, missing approval, wrong status). */
export class RecoveryError extends Error {
  readonly code: RecoveryErrorCode

  constructor(code: RecoveryErrorCode, message: string) {
    super(message)
    this.name = 'RecoveryError'
    this.code = code
  }
}

const CHECKSUM_LIMITATION =
  'Checksums are non-cryptographic: a session rewritten consistently (commands and every later digest) would also verify. Recovery addresses accidental corruption and detectable inconsistency, not deliberate tampering.'

// ---------------------------------------------------------------------------
// Current-state snapshot assessment
// ---------------------------------------------------------------------------

const KIND_BY_CODE: Record<string, CorruptionKind> = {
  NO_TABS: 'TAB_LINKS',
  TAB_KEY_MISMATCH: 'TAB_LINKS',
  BROKEN_TAB_LINK: 'TAB_LINKS',
  NON_RECIPROCAL_TAB_LINK: 'TAB_LINKS',
  RING_TRAVERSAL_MISMATCH: 'TAB_LINKS',
  HEAD_TAB_MISSING: 'TAB_LINKS',
  ACTIVE_TAB_MISSING: 'ACTIVE_TAB',
  ENTRY_MISSING: 'ENTRIES',
  ORPHAN_ENTRY: 'ENTRIES',
  ENTRY_KEY_MISMATCH: 'ENTRIES',
  ENTRY_TAB_MISMATCH: 'ENTRIES',
  INVALID_ENTRY_URL: 'ENTRIES',
  DUPLICATE_ENTRY_REFERENCE: 'HISTORY',
  INVALID_PARENT: 'ANCESTRY',
  UNREACHABLE_ENTRY: 'ANCESTRY',
  NAVIGATION_CYCLE: 'NAVIGATION_CYCLE',
  INVALID_BRANCH: 'BRANCHES',
  INVALID_COUNTER: 'COUNTERS',
  ID_NOT_BELOW_COUNTER: 'COUNTERS',
  INVALID_ID: 'COUNTERS',
}

function corruptionKinds(violations: Violation[]): CorruptionKind[] {
  return [...new Set(violations.map((v) => KIND_BY_CODE[v.code] ?? 'STRUCTURE'))].sort()
}

function mapEntries(map: HashMap<unknown>): Map<string, unknown> {
  return new Map(map.buckets.flat().map((entry) => [entry.key, entry.value]))
}

/**
 * Field-by-field comparison of a (possibly damaged) snapshot with the
 * verified state, by canonical content rather than by checksum. Hash-map
 * contents are compared by key, so bucket layout does not matter.
 */
function stateDifferences(expected: BrowserState, actual: unknown): string[] {
  try {
    const snapshot = actual as BrowserState
    const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)
    const differences: string[] = []
    if (!same(snapshot.headTabId, expected.headTabId)) differences.push('headTabId')
    if (!same(snapshot.activeTabId, expected.activeTabId)) differences.push('activeTabId')
    if (!same(snapshot.counters, expected.counters)) differences.push('counters')
    for (const [section, expectedMap, actualMap] of [
      ['tabs', expected.tabs, snapshot.tabs],
      ['entries', expected.entries, snapshot.entries],
    ] as const) {
      const want = mapEntries(expectedMap)
      const have = mapEntries(actualMap)
      for (const key of [...new Set([...want.keys(), ...have.keys()])].sort()) {
        if (!have.has(key) || !want.has(key) || !same(have.get(key), want.get(key))) differences.push(`${section}.${key}`)
      }
    }
    if (!same(snapshot.archive, expected.archive)) differences.push('archive')
    return differences
  } catch {
    return ['unreadable']
  }
}

function assessSnapshot(supplied: boolean, snapshot: unknown, verified: BrowserState | null): CurrentStateAssessment {
  if (!supplied) return { supplied, structuralViolations: [], corruptionKinds: [], matchesVerifiedState: null, differences: [] }
  const structuralViolations = validateState(snapshot as BrowserState).map((v) => ({ ...v }))
  const differences = verified ? stateDifferences(verified, snapshot) : []
  return {
    supplied,
    structuralViolations,
    corruptionKinds: corruptionKinds(structuralViolations),
    matchesVerifiedState: verified ? structuralViolations.length === 0 && differences.length === 0 : null,
    differences,
  }
}

// ---------------------------------------------------------------------------
// Diagnosis
// ---------------------------------------------------------------------------

/** What resumption needs; never exposed, only reachable through the WeakMap. */
interface VerifiedSource {
  initialState: BrowserState
  events: readonly NavigationEvent[]
  /** The engine built while verifying, positioned at the verified prefix; handed out at most once. */
  engine: NavigationEngine | null
}

/** Every result diagnoseSession returned; null source for UNRECOVERABLE results. */
const genuineResults = new WeakMap<object, VerifiedSource | null>()

function rawEvents(session: unknown): unknown[] {
  return typeof session === 'object' && session !== null && Array.isArray((session as { events?: unknown }).events)
    ? (session as { events: unknown[] }).events
    : []
}

function copyUnverified(events: unknown[], from: number): UnverifiedEvent[] {
  return events.slice(from).map((record, offset) => {
    const representable = isJsonData(record)
    return { index: from + offset, record: representable ? (JSON.parse(JSON.stringify(record)) as unknown) : null, representable }
  })
}

function scopeOf(failure: ReplayFailure): FailureScope {
  return failure.code === 'INVALID_INITIAL_STATE' || failure.code === 'INITIAL_DIGEST_MISMATCH' ? 'INITIAL_STATE' : 'SESSION_FORMAT'
}

function finish(
  status: RecoveryStatus,
  parts: {
    failure: RecoveryFailure | null
    session: SessionAssessment
    currentState: CurrentStateAssessment
    decisions: string[]
    limitations: string[]
    verifiedState: BrowserState | null
    unverifiedEvents: UnverifiedEvent[]
    source: VerifiedSource | null
  },
): RecoveryResult {
  const options: RecoveryOption[] =
    status === 'HEALTHY' || status === 'FULLY_RECOVERED' ? ['RESUME_SESSION'] : status === 'PARTIAL_RECOVERY_AVAILABLE' ? ['ACCEPT_VERIFIED_PREFIX'] : []
  const report: RecoveryReport = {
    status,
    failure: parts.failure,
    session: parts.session,
    currentState: parts.currentState,
    historyPreserved: status === 'HEALTHY' || status === 'FULLY_RECOVERED',
    requiresApproval: status === 'PARTIAL_RECOVERY_AVAILABLE',
    options,
    decisions: parts.decisions,
    limitations: parts.limitations,
  }
  const result: RecoveryResult = deepFreeze({
    status,
    report,
    verifiedState: parts.verifiedState,
    verifiedPosition: parts.session.verifiedEvents,
    unverifiedEvents: parts.unverifiedEvents,
  })
  genuineResults.set(result, parts.source)
  return result
}

/**
 * Diagnoses a session record and, optionally, a separately supplied
 * current-state snapshot (e.g. the state a client believed it had). The
 * inputs are only read, never modified or retained. The result is
 * deep-frozen and deterministic for the same inputs.
 */
export function diagnoseSession(session: unknown, options: { currentState?: unknown } = {}): RecoveryResult {
  const supplied = Object.hasOwn(options, 'currentState')
  const { result: verification, engine: verifiedEngine } = verifySessionIntoEngine(session)
  const events = rawEvents(session)

  if (!verification.ok) {
    const failure = verification.failure
    return finish('UNRECOVERABLE', {
      failure: { scope: scopeOf(failure), code: failure.code, message: failure.message, position: null },
      session: {
        eventsPresent: events.length,
        verifiedEvents: 0,
        lastVerifiedPosition: 0,
        unverifiedEvents: events.length,
        firstFailingPosition: null,
        replayFailure: failure,
        footerFailure: null,
      },
      currentState: assessSnapshot(supplied, options.currentState, null),
      decisions: [`The session cannot be verified (${failure.code}): ${failure.message}.`, 'No state is reconstructed and no resumption is offered.'],
      limitations: ['Recovery needs a supported session record with a valid initial state that matches its digest; that trustworthy source data is unavailable.'],
      verifiedState: null,
      unverifiedEvents: [],
      source: null,
    })
  }

  const prefix = verification.prefix
  const k = prefix.verifiedPosition
  const source: VerifiedSource = { initialState: prefix.initialState, events: prefix.verifiedEvents, engine: verifiedEngine }
  const sessionAssessment: SessionAssessment = {
    eventsPresent: prefix.eventsPresent,
    verifiedEvents: k,
    lastVerifiedPosition: k,
    unverifiedEvents: prefix.eventsPresent - k,
    firstFailingPosition: prefix.eventFailure?.position ?? null,
    replayFailure: prefix.eventFailure,
    footerFailure: prefix.footerFailure,
  }
  const currentState = assessSnapshot(supplied, options.currentState, prefix.state)

  if (prefix.eventFailure) {
    const failure = prefix.eventFailure
    const n = prefix.eventsPresent
    return finish('PARTIAL_RECOVERY_AVAILABLE', {
      failure: { scope: 'EVENT', code: failure.code, message: failure.message, position: failure.position },
      session: sessionAssessment,
      currentState,
      decisions: [
        `Events 1-${k} verified (state at position ${k} reconstructed); event ${k + 1} failed verification (${failure.code}).`,
        `${n - k} event(s) from position ${k + 1} cannot be verified; they are kept separately and unmodified.`,
        'A continuation from the verified prefix requires explicit approval; nothing has been resumed.',
      ],
      limitations: [
        `Accepting continues from position ${k}: recorded events ${k + 1}-${n} are not part of the continued session (they remain in the original record and in unverifiedEvents).`,
        'Events after the first failure are not verified individually; some of them may be genuine.',
        ...(prefix.footerFailure ? ['The session footer is also inconsistent; events may be missing from the end of the record.'] : []),
        CHECKSUM_LIMITATION,
      ],
      verifiedState: prefix.state,
      unverifiedEvents: copyUnverified(events, k),
      source,
    })
  }

  if (prefix.footerFailure) {
    const failure = prefix.footerFailure
    return finish('PARTIAL_RECOVERY_AVAILABLE', {
      failure: { scope: 'ENVELOPE', code: failure.code, message: failure.message, position: null },
      session: sessionAssessment,
      currentState,
      decisions: [
        `All ${k} present events verified, but the session footer is inconsistent: ${failure.message}.`,
        'This is an envelope inconsistency, not an event failure: every present event is trustworthy, but completeness cannot be confirmed.',
        'A continuation requires explicit approval; nothing has been resumed.',
      ],
      limitations: [
        'Events may be missing from the end of the record; they cannot be detected individually or reconstructed.',
        CHECKSUM_LIMITATION,
      ],
      verifiedState: prefix.state,
      unverifiedEvents: [],
      source,
    })
  }

  const verifiedAll = `All ${k} recorded events and the session footer verified.`
  if (!supplied || currentState.matchesVerifiedState) {
    return finish('HEALTHY', {
      failure: null,
      session: sessionAssessment,
      currentState,
      decisions: [
        verifiedAll,
        supplied ? 'The supplied current state equals the verified state.' : 'No current-state snapshot was supplied; the verified final state is authoritative.',
        'No recovery is necessary.',
      ],
      limitations: [CHECKSUM_LIMITATION],
      verifiedState: prefix.state,
      unverifiedEvents: [],
      source,
    })
  }

  const invalid = currentState.structuralViolations.length > 0
  return finish('FULLY_RECOVERED', {
    failure: invalid
      ? { scope: 'CURRENT_STATE', code: 'STRUCTURALLY_INVALID', message: `the supplied state violates structural invariants (${currentState.corruptionKinds.join(', ')})`, position: null }
      : { scope: 'CURRENT_STATE', code: 'DIVERGED_FROM_HISTORY', message: `the supplied state is structurally valid but differs from the verified history (${currentState.differences.length} difference(s))`, position: null },
    session: sessionAssessment,
    currentState,
    decisions: [
      verifiedAll,
      invalid
        ? `The supplied current state is structurally invalid (${currentState.corruptionKinds.join(', ')}).`
        : 'The supplied current state is structurally valid but disagrees with the verified history.',
      'The verified final state replaces it; every recorded event, tab, entry, branch and counter is preserved.',
    ],
    limitations: ['The supplied state is not repaired; it is replaced by the state reconstructed from history.', CHECKSUM_LIMITATION],
    verifiedState: prefix.state,
    unverifiedEvents: [],
    source,
  })
}

// ---------------------------------------------------------------------------
// Resumption
// ---------------------------------------------------------------------------

/**
 * A live engine at the verified prefix: the engine built during diagnosis
 * the first time (it is then released, so it is never shared), otherwise an
 * independent engine rebuilt through the public API, with every event
 * checked against the verified one.
 */
function rebuild(source: VerifiedSource): NavigationEngine {
  const verified = source.engine
  if (verified) {
    source.engine = null
    if (verified.log.length === source.events.length) return verified
  }
  const engine = new NavigationEngine(source.initialState)
  for (const expected of source.events) {
    const produced = engine.dispatch(expected.command)
    if (canonicalJson(produced) !== canonicalJson(expected)) {
      throw new RecoveryError('REBUILD_DIVERGED', `rebuilt event ${produced.seq} differs from the verified event`)
    }
  }
  return engine
}

function sourceOf(result: RecoveryResult): VerifiedSource {
  if (typeof result !== 'object' || result === null || !genuineResults.has(result)) {
    throw new RecoveryError('NOT_A_RECOVERY_RESULT', 'only results returned by diagnoseSession can be used for recovery')
  }
  const source = genuineResults.get(result)
  if (!source) throw new RecoveryError('UNRECOVERABLE', 'the session could not be verified')
  return source
}

/**
 * A live engine for a HEALTHY or FULLY_RECOVERED result. It keeps the
 * original initial state and digest, every recorded event with its seq and
 * digest chain, the counters and the verified state; the next command gets
 * seq eventCount + 1. The first resumption of a result reuses the engine
 * built during diagnosis; later ones rebuild by replaying again.
 */
export function resumeRecovered(result: RecoveryResult): NavigationEngine {
  const source = sourceOf(result)
  if (result.status === 'PARTIAL_RECOVERY_AVAILABLE') {
    throw new RecoveryError('APPROVAL_REQUIRED', 'a partial recovery must be accepted with acceptPartialRecovery')
  }
  if (result.status === 'UNRECOVERABLE') throw new RecoveryError('UNRECOVERABLE', 'the session could not be verified')
  return rebuild(source)
}

/**
 * Diagnoses and, if the session fully verifies, resumes it. Partial and
 * unrecoverable sessions are never resumed here.
 */
export function resumeSession(session: unknown): { ok: true; engine: NavigationEngine; recovery: RecoveryResult } | { ok: false; recovery: RecoveryResult } {
  const recovery = diagnoseSession(session)
  return recovery.status === 'HEALTHY'
    ? Object.freeze({ ok: true, engine: resumeRecovered(recovery), recovery })
    : Object.freeze({ ok: false, recovery })
}

/**
 * Explicitly accepts a PARTIAL_RECOVERY_AVAILABLE result: builds a live
 * engine continuing the verified prefix (events 1..k, next seq k + 1) and
 * returns the unverified events separately. The approval must say
 * `acceptHistoryLoss: true` and restate the reviewed `verifiedPosition`.
 * The original record is not modified.
 */
export function acceptPartialRecovery(result: RecoveryResult, approval: PartialRecoveryApproval): AcceptedPartialRecovery {
  const source = sourceOf(result)
  if (result.status !== 'PARTIAL_RECOVERY_AVAILABLE') {
    throw new RecoveryError('NOT_PARTIAL', `only PARTIAL_RECOVERY_AVAILABLE results can be accepted (got ${result.status})`)
  }
  if (typeof approval !== 'object' || approval === null || approval.acceptHistoryLoss !== true) {
    throw new RecoveryError('APPROVAL_REQUIRED', 'partial recovery requires { acceptHistoryLoss: true, verifiedPosition }')
  }
  if (approval.verifiedPosition !== result.verifiedPosition) {
    throw new RecoveryError('APPROVAL_MISMATCH', `the approval names position ${String(approval.verifiedPosition)} but the reviewed result verified ${result.verifiedPosition}`)
  }
  const engine = rebuild(source)
  const report: RecoveryReport = deepFreeze({
    ...result.report,
    decisions: [
      ...result.report.decisions,
      `Partial recovery approved at position ${result.verifiedPosition}; the continuation's next event is ${result.verifiedPosition + 1}.`,
    ],
  })
  return Object.freeze({ engine, report, unverifiedEvents: result.unverifiedEvents })
}
