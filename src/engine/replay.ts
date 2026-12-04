/**
 * Deterministic replay and historical state inspection.
 *
 * Replay never re-implements navigation: every recorded event is re-executed
 * with `recordStep`, the same function `NavigationEngine.dispatch` uses, and
 * the produced event is compared field by field with the recorded one.
 * Nothing here touches a live engine: sessions are read, never modified.
 *
 * Positions: 0 is the initial state; N is the state after the first N events.
 */
import type { BrowserState, TabId } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import type {
  HistoricalGraphResult,
  ReplayFailure,
  ReplayFailureCode,
  ReplayResult,
  ReplaySession,
  ReplayStats,
  TimelineOptions,
} from '../types/replay'
import { deepFreeze } from '../utils/helpers'
import { canonicalJson, checksum, stateDigest } from './digest'
import { InvalidStateError, NavigationEngine, adoptState, recordStep } from './engine'
import { copyCommand } from './eventLog'
import { getNavigationGraph } from './queries'

export const REPLAY_SESSION_FORMAT = 'navtrace.replay-session'
export const REPLAY_FORMAT_VERSION = 1
/** Bump whenever command semantics change in a way that alters recorded outcomes or states. */
export const ENGINE_SEMANTICS_VERSION = 1

/** Default interval bounds: the default spreads maxCheckpoints over the session, between these limits. */
const MIN_DEFAULT_INTERVAL = 10
const MAX_DEFAULT_INTERVAL = 100
const DEFAULT_MAX_CHECKPOINTS = 64
/** Verified states of the most recently queried positions kept per timeline, besides interval checkpoints. */
const RECENT_POSITIONS = 4
const MAX_JSON_DEPTH = 64
const OUTCOMES = ['applied', 'noop', 'rejected']

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/**
 * The engine's session so far: its initial snapshot and every audit event.
 * Deep-frozen and JSON-compatible. It shares only frozen objects with the
 * engine, so neither side can change the other.
 */
export function captureSession(engine: NavigationEngine): ReplaySession {
  const events = engine.log
  return deepFreeze({
    format: REPLAY_SESSION_FORMAT,
    formatVersion: REPLAY_FORMAT_VERSION,
    semanticsVersion: ENGINE_SEMANTICS_VERSION,
    initialState: engine.initialState,
    initialStateDigest: engine.initialStateDigest,
    eventCount: events.length,
    finalEventDigest: events.length > 0 ? events[events.length - 1]!.eventDigest : engine.initialStateDigest,
    events: events as NavigationEvent[],
  })
}

// ---------------------------------------------------------------------------
// Reading and checking untrusted session records
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * True for data that JSON.stringify/JSON.parse reproduces exactly: null,
 * booleans, strings, finite numbers other than -0, dense arrays and plain
 * objects with own data properties. Reads property descriptors, so getters
 * are never invoked.
 */
export function isJsonData(value: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) return false
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object') return false
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, i)
        if (!descriptor || !('value' in descriptor) || !isJsonData(descriptor.value, depth + 1)) return false
      }
      return true
    }
    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor) || !isJsonData(descriptor.value, depth + 1)) return false
    }
    return true
  } catch {
    return false
  }
}

/** Deep-frozen independent copy of verified JSON data. */
function copyJson<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T)
}

function eventShapeProblem(event: Record<string, unknown>): string | null {
  const isNullableString = (v: unknown) => v === null || typeof v === 'string'
  if (!Number.isSafeInteger(event.seq)) return 'seq is not an integer'
  if (!Object.hasOwn(event, 'command')) return 'command is missing'
  if (!isNullableString(event.commandType)) return 'commandType is not a string or null'
  const tabs = event.tabs
  if (!isRecord(tabs) || ![tabs.activeBefore, tabs.target, tabs.activeAfter].every(isNullableString)) return 'tabs is malformed'
  if (!OUTCOMES.includes(event.outcome as string)) return `outcome ${String(event.outcome)} is not applied, noop or rejected`
  if (!isNullableString(event.reason)) return 'reason is not a string or null'
  const validation = event.validation
  if (!isRecord(validation) || typeof validation.preState !== 'string' || typeof validation.candidate !== 'string' || !Array.isArray(validation.violations)) {
    return 'validation is malformed'
  }
  for (const key of ['stateDigestBefore', 'stateDigestAfter', 'commandDigest', 'eventDigest']) {
    if (typeof event[key] !== 'string') return `${key} is not a string`
  }
  return null
}

type EventSlot = { ok: true; event: NavigationEvent } | { ok: false; code: ReplayFailureCode; message: string }

function readEvent(event: unknown): EventSlot {
  if (!isRecord(event)) return { ok: false, code: 'INVALID_EVENT', message: 'event is not an object' }
  const command = Object.getOwnPropertyDescriptor(event, 'command')
  if (command && !('value' in command && isJsonData(command.value))) {
    return { ok: false, code: 'UNSUPPORTED_COMMAND_REPRESENTATION', message: 'command is not JSON data' }
  }
  if (!isJsonData(event)) return { ok: false, code: 'INVALID_EVENT', message: 'event is not JSON data' }
  const copy = copyJson(event)
  const problem = eventShapeProblem(copy)
  if (problem) return { ok: false, code: 'INVALID_EVENT', message: problem }
  if (canonicalJson(copyCommand(copy.command)) !== canonicalJson(copy.command)) {
    return { ok: false, code: 'UNSUPPORTED_COMMAND_REPRESENTATION', message: 'command is not in the canonical logged form (e.g. nested deeper than the engine logs)' }
  }
  return { ok: true, event: copy as unknown as NavigationEvent }
}

interface Checkpoint {
  position: number
  state: BrowserState
  stateDigest: string
  /** eventDigest at `position` (initial state digest at 0): the lineage of the verified prefix. */
  lineage: string
}

interface ReadSession {
  initial: Checkpoint
  events: EventSlot[]
  /** Footer fields as recorded. Strict mode guarantees a matching count and a string digest. */
  declaredEventCount: unknown
  finalEventDigest: unknown
}

function sessionFailure(code: ReplayFailureCode, message: string, extra: Partial<ReplayFailure> = {}): ReplayFailure {
  return { code, message, position: null, lastVerifiedPosition: 0, ...extra }
}

/**
 * Reads an untrusted record. In strict mode (normal replay) a missing,
 * mistyped or inconsistent footer (eventCount, finalEventDigest) fails the
 * whole session. In prefix mode the footer is left for the caller to judge,
 * so that the events can still be verified; the format, versions, initial
 * state and initial digest are equally strict in both modes.
 */
function readSession(input: unknown, strictFooter: boolean): { ok: true; session: ReadSession } | { ok: false; failure: ReplayFailure } {
  const fail = (code: ReplayFailureCode, message: string, extra?: Partial<ReplayFailure>) =>
    ({ ok: false, failure: sessionFailure(code, message, extra) }) as const
  if (!isRecord(input) || input.format !== REPLAY_SESSION_FORMAT) {
    return fail('INVALID_SESSION', `not a ${REPLAY_SESSION_FORMAT} record`)
  }
  if (input.formatVersion !== REPLAY_FORMAT_VERSION || input.semanticsVersion !== ENGINE_SEMANTICS_VERSION) {
    return fail('UNSUPPORTED_VERSION', 'unsupported session format or semantics version', {
      expected: { formatVersion: REPLAY_FORMAT_VERSION, semanticsVersion: ENGINE_SEMANTICS_VERSION },
      actual: { formatVersion: input.formatVersion, semanticsVersion: input.semanticsVersion },
    })
  }
  const { events, eventCount, initialStateDigest, finalEventDigest } = input
  if (!Array.isArray(events) || typeof initialStateDigest !== 'string' || !Object.hasOwn(input, 'initialState')) {
    return fail('INVALID_SESSION', 'session header is missing or mistyped (events, initialStateDigest, initialState)')
  }
  if (strictFooter && (!Number.isSafeInteger(eventCount) || typeof finalEventDigest !== 'string')) {
    return fail('INVALID_SESSION', 'session footer is missing or mistyped (eventCount, finalEventDigest)')
  }
  if (strictFooter && events.length !== eventCount) {
    return fail('INCOMPLETE_SESSION', `header declares ${String(eventCount)} events but ${events.length} are present`, { expected: eventCount, actual: events.length })
  }

  let initialState: BrowserState
  try {
    if (!isJsonData(input.initialState)) throw new InvalidStateError([{ kind: 'structural', code: 'MALFORMED_STATE', message: 'initial state is not JSON data' }])
    initialState = adoptState(JSON.parse(JSON.stringify(input.initialState)) as BrowserState)
  } catch (error) {
    const violations = error instanceof InvalidStateError ? error.violations.map((v) => v.code) : [String(error)]
    return fail('INVALID_INITIAL_STATE', 'the initial state is not a valid navigation state', { actual: violations })
  }
  const digest = stateDigest(initialState)
  if (digest !== initialStateDigest) {
    return fail('INITIAL_DIGEST_MISMATCH', 'the initial state does not match its recorded digest', { expected: initialStateDigest, actual: digest })
  }
  return {
    ok: true,
    session: {
      initial: { position: 0, state: initialState, stateDigest: digest, lineage: digest },
      events: (events as unknown[]).map(readEvent),
      declaredEventCount: eventCount,
      finalEventDigest,
    },
  }
}

// ---------------------------------------------------------------------------
// Verified replay
// ---------------------------------------------------------------------------

type Comparison = [field: string, code: ReplayFailureCode, pick: (event: NavigationEvent) => unknown]

/** Event content compared after re-execution, in reporting priority order. */
const COMPARISONS: Comparison[] = [
  ['commandType', 'COMMAND_TYPE_MISMATCH', (e) => e.commandType],
  ['tabs', 'TAB_MISMATCH', (e) => e.tabs],
  ['outcome', 'OUTCOME_MISMATCH', (e) => ({ outcome: e.outcome, reason: e.reason })],
  ['validation', 'VALIDATION_MISMATCH', (e) => e.validation],
  ['stateDigestAfter', 'STATE_DIGEST_AFTER_MISMATCH', (e) => e.stateDigestAfter],
]

/** Where verification stands: position, state digest and event-digest lineage. */
type Cursor = Pick<Checkpoint, 'position' | 'stateDigest' | 'lineage'>

function eventFailure(from: Cursor, code: ReplayFailureCode, message: string, extra: Partial<ReplayFailure> = {}): ReplayFailure {
  return { code, message, position: from.position + 1, lastVerifiedPosition: from.position, ...extra }
}

/** Checks a recorded event before it is re-executed: readable, next in sequence, unmodified command, matching pre-state. */
function precheck(from: Cursor, slot: EventSlot): { ok: true; recorded: NavigationEvent } | { ok: false; failure: ReplayFailure } {
  const position = from.position + 1
  if (!slot.ok) return { ok: false, failure: eventFailure(from, slot.code, slot.message) }
  const recorded = slot.event
  if (recorded.seq !== position) {
    const kind = recorded.seq > position ? 'an event is missing' : 'an event is duplicated or out of order'
    return { ok: false, failure: eventFailure(from, 'SEQUENCE_MISMATCH', `expected seq ${position} but found ${recorded.seq}: ${kind}`, { expected: position, actual: recorded.seq }) }
  }
  const commandDigest = checksum(recorded.command)
  if (commandDigest !== recorded.commandDigest) {
    return { ok: false, failure: eventFailure(from, 'COMMAND_MODIFIED', 'the command does not match its recorded command digest', { expected: recorded.commandDigest, actual: commandDigest }) }
  }
  if (recorded.stateDigestBefore !== from.stateDigest) {
    return { ok: false, failure: eventFailure(from, 'STATE_DIGEST_BEFORE_MISMATCH', 'the recorded pre-state digest differs from the replayed state', { expected: recorded.stateDigestBefore, actual: from.stateDigest }) }
  }
  return { ok: true, recorded }
}

/** Compares the re-produced event with the recorded one; null if they match exactly (including the chained digest). */
function compareProduced(from: Cursor, recorded: NavigationEvent, produced: NavigationEvent): ReplayFailure | null {
  const differing = COMPARISONS.filter(([, , pick]) => canonicalJson(pick(recorded)) !== canonicalJson(pick(produced)))
  if (differing.length > 0) {
    const [field, code, pick] = differing[0]!
    return eventFailure(from, code, `recorded ${field} differs from the replayed result`, {
      expected: pick(recorded),
      actual: pick(produced),
      differences: differing.map(([name]) => name),
    })
  }
  if (produced.eventDigest !== recorded.eventDigest) {
    return eventFailure(from, 'EVENT_DIGEST_MISMATCH', 'event content matches replay but the chained event digest does not: the record was edited or re-sealed', {
      expected: recorded.eventDigest,
      actual: produced.eventDigest,
    })
  }
  return null
}

/**
 * Re-executes and verifies one recorded event. Returns the verified
 * checkpoint after it, or the failure.
 */
function verifyEvent(from: Checkpoint, slot: EventSlot): { ok: true; next: Checkpoint; event: NavigationEvent } | { ok: false; failure: ReplayFailure } {
  const checked = precheck(from, slot)
  if (!checked.ok) return checked
  const position = from.position + 1
  const step = recordStep(from.state, { seq: position, stateDigest: from.stateDigest, previousEventDigest: from.lineage }, checked.recorded.command)
  const failure = compareProduced(from, checked.recorded, step.event)
  if (failure) return { ok: false, failure }
  return { ok: true, next: { position, state: step.state, stateDigest: step.stateDigest, lineage: step.event.eventDigest }, event: step.event }
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved < 1) throw new RangeError(`${name} must be a positive integer, got ${String(value)}`)
  return resolved
}

/** Module-private hook (assigned in ReplayTimeline's static block) used by engineTimeline. */
let inheritCheckpoints: (target: ReplayTimeline, source: ReplayTimeline) => void = () => undefined

/**
 * Verified, checkpoint-assisted access to one session's timeline.
 *
 * The constructor takes a private deep-frozen JSON copy of the session, so
 * later changes to the caller's object can never make cached checkpoints
 * stale, and checkpoints of different sessions live in different instances.
 * Checkpoints are only ever created here, from states this instance reached
 * by verified replay of the same event prefix; they cannot be supplied from
 * outside, and a state is never trusted because it is frozen or because its
 * digest matches.
 *
 * Besides the interval checkpoints (`checkpointPositions`, at most
 * `maxCheckpoints`), a timeline keeps the furthest position it has verified
 * and the states of its last few queried positions (RECENT_POSITIONS), so
 * repeated and neighbouring queries resume from close by. Both are bounded
 * and hold only states this instance verified (or, for engineTimeline,
 * states verified for an identical initial state and event prefix).
 */
export class ReplayTimeline {
  readonly #interval: number
  readonly #maxCheckpoints: number
  readonly #failure: ReplayFailure | null
  readonly #session: ReadSession | null
  readonly #sessionId: string
  readonly #checkpoints = new Map<number, Checkpoint>()
  /** The furthest verified position (never beyond a failing event). */
  #tip: Checkpoint | null = null
  /** Verified states of the most recently queried positions, newest last. */
  #recent: Checkpoint[] = []
  #lastReplay: ReplayStats | null = null

  static {
    /**
     * Copies `source`'s verified states into `target` for the longest
     * prefix on which both sessions are identical: same initial state
     * content, and events 1..k identical record by record (compared by full
     * JSON content, not by digest). By determinism of replay, the verified
     * state after k identical events of an identical initial state is the
     * same state. Nothing is copied when the sessions start differently.
     */
    inheritCheckpoints = (target, source) => {
      const a = source.#session
      const b = target.#session
      if (!a || !b || a.initial.stateDigest !== b.initial.stateDigest) return
      if (JSON.stringify(a.initial.state) !== JSON.stringify(b.initial.state)) return
      const known = [...source.#checkpoints.values(), ...(source.#tip ? [source.#tip] : []), ...source.#recent]
      const furthest = Math.min(Math.max(...known.map((c) => c.position)), b.events.length)
      let shared = 0
      while (shared < furthest) {
        const x = a.events[shared]
        const y = b.events[shared]
        if (!x?.ok || !y?.ok || JSON.stringify(x.event) !== JSON.stringify(y.event)) break
        shared++
      }
      for (const checkpoint of known) {
        if (checkpoint.position === 0 || checkpoint.position > shared) continue
        const onGrid = checkpoint.position % target.#interval === 0
        if (onGrid && !target.#checkpoints.has(checkpoint.position) && target.#checkpoints.size < target.#maxCheckpoints) {
          target.#checkpoints.set(checkpoint.position, checkpoint)
        }
        target.#remember(checkpoint)
      }
      target.#recent = target.#recent.filter((c) => c.position <= shared)
      for (const checkpoint of source.#recent) if (checkpoint.position <= shared && !target.#recent.includes(checkpoint)) target.#recent.push(checkpoint)
      target.#recent = target.#recent.slice(-RECENT_POSITIONS)
    }
  }

  constructor(session: unknown, options: TimelineOptions = {}) {
    const explicitInterval = options.checkpointInterval === undefined ? null : positiveInteger(options.checkpointInterval, MAX_DEFAULT_INTERVAL, 'checkpointInterval')
    this.#maxCheckpoints = positiveInteger(options.maxCheckpoints, DEFAULT_MAX_CHECKPOINTS, 'maxCheckpoints')
    const read = readSession(session, true)
    // Default: spread the checkpoint budget over the whole session, at most every
    // MAX_DEFAULT_INTERVAL and at least every MIN_DEFAULT_INTERVAL events.
    const length = read.ok ? read.session.events.length : 0
    this.#interval =
      explicitInterval ?? Math.min(MAX_DEFAULT_INTERVAL, Math.max(MIN_DEFAULT_INTERVAL, Math.ceil(length / Math.max(1, this.#maxCheckpoints - 1))))
    if (read.ok) {
      this.#session = read.session
      this.#failure = null
      this.#checkpoints.set(0, read.session.initial)
      this.#sessionId = checksum({
        initialStateDigest: read.session.initial.stateDigest,
        eventCount: read.session.events.length,
        finalEventDigest: read.session.finalEventDigest,
      })
    } else {
      this.#session = null
      this.#failure = deepFreeze(read.failure)
      this.#sessionId = ''
    }
  }

  /** Number of events in the session (0 if the record is invalid). */
  get length(): number {
    return this.#session?.events.length ?? 0
  }

  /** Checksum identifying this session (initial digest, event count, final event digest); '' if invalid. */
  get sessionId(): string {
    return this.#sessionId
  }

  /** Positions of the stored verified checkpoints, ascending. */
  get checkpointPositions(): readonly number[] {
    return Object.freeze([...this.#checkpoints.keys()].sort((a, b) => a - b))
  }

  /** Where the last successful or failed replay started and how many events it re-executed. */
  get lastReplay(): ReplayStats | null {
    return this.#lastReplay
  }

  /** The verified state after the first `position` events. */
  stateAt(position: number): ReplayResult {
    if (this.#failure || !this.#session) return deepFreeze({ ok: false, failure: this.#failure! })
    const session = this.#session
    const length = session.events.length
    if (!Number.isSafeInteger(position) || position < 0 || position > length) {
      return deepFreeze({ ok: false, failure: sessionFailure('INVALID_POSITION', `position must be an integer from 0 to ${length}`, { actual: position }) })
    }

    let current = this.#nearestCheckpoint(position)
    const startPosition = current.position
    while (current.position < position) {
      const verified = verifyEvent(current, session.events[current.position]!)
      if (!verified.ok) {
        this.#lastReplay = { startPosition, eventsReplayed: current.position - startPosition }
        this.#remember(current)
        return deepFreeze({ ok: false, failure: verified.failure })
      }
      current = verified.next
      this.#maybeCheckpoint(current)
    }
    this.#lastReplay = { startPosition, eventsReplayed: position - startPosition }
    this.#remember(current)
    if (!this.#recent.includes(current)) this.#recent = [...this.#recent.filter((c) => c.position !== current.position), current].slice(-RECENT_POSITIONS)

    if (position === length && current.lineage !== session.finalEventDigest) {
      return deepFreeze({
        ok: false,
        failure: sessionFailure('INCOMPLETE_SESSION', 'all events verified, but the last event digest does not match finalEventDigest: events are missing from the end', {
          lastVerifiedPosition: length,
          expected: session.finalEventDigest,
          actual: current.lineage,
        }),
      })
    }
    return deepFreeze({
      ok: true,
      position,
      eventCount: length,
      state: current.state,
      stateDigest: current.stateDigest,
      eventDigest: current.lineage,
    })
  }

  /** The verified navigation graph of a tab (default: the then-active tab) after `position` events. */
  graphAt(position: number, tabId?: TabId): HistoricalGraphResult {
    const result = this.stateAt(position)
    if (!result.ok) return result
    return deepFreeze({ ok: true, position, graph: getNavigationGraph(result.state, tabId ?? result.state.activeTabId) })
  }

  /** Verifies the whole session; on success returns the final state. */
  verify(): ReplayResult {
    return this.stateAt(this.length)
  }

  /** Records a verified checkpoint as the tip if it is the furthest verified position so far. */
  #remember(checkpoint: Checkpoint): void {
    if (!this.#tip || checkpoint.position > this.#tip.position) this.#tip = checkpoint
  }

  #nearestCheckpoint(position: number): Checkpoint {
    let best = this.#checkpoints.get(0)!
    const candidates = [...this.#checkpoints.values(), ...this.#recent, ...(this.#tip ? [this.#tip] : [])]
    for (const checkpoint of candidates) {
      if (checkpoint.position <= position && checkpoint.position > best.position) best = checkpoint
    }
    // Defensive lineage check: a checkpoint must belong to this session's verified prefix.
    const expectedLineage = best.position === 0 ? this.#session!.initial.lineage : this.#lineageAt(best.position)
    if (best.lineage !== expectedLineage) throw new Error(`checkpoint at ${best.position} does not belong to this session`)
    return best
  }

  #lineageAt(position: number): string | undefined {
    const slot = this.#session!.events[position - 1]
    return slot?.ok ? slot.event.eventDigest : undefined
  }

  #maybeCheckpoint(checkpoint: Checkpoint): void {
    if (checkpoint.position % this.#interval !== 0 || this.#checkpoints.has(checkpoint.position)) return
    if (this.#checkpoints.size >= this.#maxCheckpoints) return
    this.#checkpoints.set(checkpoint.position, checkpoint)
  }
}

// ---------------------------------------------------------------------------
// Verified timelines of live engines
// ---------------------------------------------------------------------------

const engineTimelines = new WeakMap<NavigationEngine, { log: readonly NavigationEvent[]; timeline: ReplayTimeline }>()

/**
 * A ReplayTimeline over a live engine's current session (captureSession),
 * reused across calls while the engine's log is unchanged. After the engine
 * dispatches more commands, a new timeline is built for the longer session
 * and inherits the verified states of the previous one only for the prefix
 * on which both sessions are identical (compared by content), so only the
 * new events need replaying. Verification itself is never skipped: every
 * event of the session is verified by replay, once.
 */
export function engineTimeline(engine: NavigationEngine): ReplayTimeline {
  const log = engine.log
  const cached = engineTimelines.get(engine)
  if (cached && cached.log === log) return cached.timeline
  const timeline = new ReplayTimeline(captureSession(engine))
  if (cached) inheritCheckpoints(timeline, cached.timeline)
  engineTimelines.set(engine, { log, timeline })
  return timeline
}

// ---------------------------------------------------------------------------
// One-shot functions (no cache kept between calls)
// ---------------------------------------------------------------------------

const ONE_SHOT: TimelineOptions = { checkpointInterval: Number.MAX_SAFE_INTEGER, maxCheckpoints: 1 }

/** Verifies every event of the session and returns the final state. */
export function replaySession(session: unknown): ReplayResult {
  return new ReplayTimeline(session, ONE_SHOT).verify()
}

/** Same as replaySession: success means every event and the session footer verified. */
export function verifySession(session: unknown): ReplayResult {
  return replaySession(session)
}

/** The verified state after the first `position` events (0 = initial state). Verifies only that prefix. */
export function getStateAt(session: unknown, position: number): ReplayResult {
  return new ReplayTimeline(session, ONE_SHOT).stateAt(position)
}

/** The session's validated initial state (position 0). */
export function getInitialState(session: unknown): ReplayResult {
  return getStateAt(session, 0)
}

/** The navigation graph of a tab after the first `position` events (default tab: the then-active tab). */
export function getNavigationGraphAt(session: unknown, position: number, tabId?: TabId): HistoricalGraphResult {
  return new ReplayTimeline(session, ONE_SHOT).graphAt(position, tabId)
}

// ---------------------------------------------------------------------------
// Prefix verification (for recovery)
// ---------------------------------------------------------------------------

/** The longest verifiable prefix of a session whose envelope and initial state verified. */
export interface VerifiedPrefix {
  /** Number of verified events; `state` is the state at this position. */
  verifiedPosition: number
  /** Events present in the record (verified or not). */
  eventsPresent: number
  initialState: BrowserState
  initialStateDigest: string
  state: BrowserState
  stateDigest: string
  /** eventDigest at verifiedPosition (initial state digest at 0). */
  eventDigest: string
  /** Events 1..verifiedPosition as re-produced by replay (identical to the recorded ones). */
  verifiedEvents: readonly NavigationEvent[]
  /** The first event that failed verification, or null if every present event verified. */
  eventFailure: ReplayFailure | null
  /** eventCount / finalEventDigest inconsistency, or null. */
  footerFailure: ReplayFailure | null
}

export type PrefixVerificationResult = { ok: true; prefix: VerifiedPrefix } | { ok: false; failure: ReplayFailure }

/**
 * Verifies as much of a session as can be trusted, without the strict
 * all-or-nothing footer rule of normal replay. The format, versions, initial
 * state and initial digest must verify (otherwise `ok: false`: nothing can be
 * trusted). Events are then verified exactly as in normal replay, stopping at
 * the first one that fails. Footer metadata is checked last and reported
 * separately: a wrong eventCount is reported whenever it is wrong; a
 * finalEventDigest mismatch can only be judged when every present event
 * verified. Normal replay (`replaySession`, `ReplayTimeline`) is unchanged.
 */
export function verifySessionPrefix(session: unknown): PrefixVerificationResult {
  return verifySessionIntoEngine(session).result
}

/**
 * verifySessionPrefix, performed by dispatching every recorded command into
 * a fresh engine (NavigationEngine.dispatchIf) instead of into detached
 * states: each step is committed only after the produced event matched the
 * recorded one, so the engine always stands exactly at the verified
 * prefix. Returns that engine alongside the result (null when the envelope
 * or initial state failed), so that recovery can resume without a second
 * replay. Internal to the recovery engine: callers that want a live engine
 * use resumeSession / resumeRecovered / acceptPartialRecovery, which keep
 * the approval rules.
 */
export function verifySessionIntoEngine(session: unknown): { result: PrefixVerificationResult; engine: NavigationEngine | null } {
  const read = readSession(session, false)
  if (!read.ok) return { result: deepFreeze(read), engine: null }
  const { initial, events, declaredEventCount, finalEventDigest } = read.session
  const engine = new NavigationEngine(initial.state)
  let current: Cursor = initial
  let failed: ReplayFailure | null = null
  for (const slot of events) {
    const checked = precheck(current, slot)
    if (!checked.ok) {
      failed = checked.failure
      break
    }
    const verdict: { failure: ReplayFailure | null } = { failure: null }
    const from = current
    const produced = engine.dispatchIf(checked.recorded.command, (event) => {
      verdict.failure = compareProduced(from, checked.recorded, event)
      return verdict.failure === null
    })
    if (!produced) {
      failed = verdict.failure
      break
    }
    current = { position: from.position + 1, stateDigest: produced.stateDigestAfter, lineage: produced.eventDigest }
  }

  let footerFailure: ReplayFailure | null = null
  if (declaredEventCount !== events.length) {
    footerFailure = sessionFailure('INCOMPLETE_SESSION', `header declares ${String(declaredEventCount)} events but ${events.length} are present`, {
      lastVerifiedPosition: current.position,
      expected: declaredEventCount,
      actual: events.length,
    })
  } else if (failed === null && finalEventDigest !== current.lineage) {
    footerFailure = sessionFailure('INCOMPLETE_SESSION', 'every present event verified, but the last one does not chain to finalEventDigest: events may be missing from the end', {
      lastVerifiedPosition: current.position,
      expected: finalEventDigest,
      actual: current.lineage,
    })
  }

  const result: PrefixVerificationResult = deepFreeze({
    ok: true,
    prefix: {
      verifiedPosition: current.position,
      eventsPresent: events.length,
      initialState: engine.initialState,
      initialStateDigest: engine.initialStateDigest,
      state: engine.state,
      stateDigest: current.stateDigest,
      eventDigest: current.lineage,
      verifiedEvents: engine.log,
      eventFailure: failed,
      footerFailure,
    },
  })
  return { result, engine }
}
