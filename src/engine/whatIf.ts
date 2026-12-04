/**
 * What-if navigation: verified session forking, alternative sessions,
 * lineage and lineage-aware session comparison.
 *
 * An alternative session is an ordinary NavigationEngine whose initial
 * state (event 0) is a verified historical state of a parent session. It
 * uses the normal dispatcher, validator, branch archive and event log;
 * nothing here re-implements navigation. Parents are only read: their
 * engines, logs and checkpoints are never modified.
 *
 * Identity: a lineage `fingerprint` is a deterministic content fingerprint
 * of the fork point (two forks of the same point share it); `id` is an
 * instance identifier supplied by the caller, or derived from the
 * fingerprint and then explicitly not unique. Digests are non-cryptographic
 * and are never treated as proof of identity: fork states and common
 * ancestors are confirmed by comparing state content.
 */
import type { BrowserState, IdCounters, TabNode } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import type { NavigationEntry } from '../types/history'
import type { RecoveryResult } from '../types/recovery'
import type { ReplayFailure, ReplayResult } from '../types/replay'
import type {
  AlternativeSessionRecord,
  CommonAncestor,
  EntrySummary,
  ForkFailure,
  ForkLineage,
  ForkOptions,
  ForkVerification,
  IdScope,
  Relationship,
  ScopedId,
  SessionComparison,
  SideSummary,
  TabComparison,
  TabView,
} from '../types/whatIf'
import { type IdKind, deepFreeze, parseId } from '../utils/helpers'
import { canonicalJson, checksum } from './digest'
import { NavigationEngine } from './engine'
import { diagnoseSession, resumeRecovered } from './recovery'
import { ReplayTimeline, captureSession, engineTimeline, isJsonData } from './replay'

const LINEAGE_FORMAT = 'navtrace.fork-lineage'
const RECORD_FORMAT = 'navtrace.alternative-session'
const DIGEST_PATTERN = /^[0-9a-f]{16}$/
const MAX_TEXT = 200
const MAX_LINEAGE_DEPTH = 1000
const VERIFICATIONS: ForkVerification[] = ['FULL_SESSION', 'PREFIX']
const CONSTRUCTION_TOKEN = Symbol('AlternativeSession')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_TEXT
}

function mapOf<V>(map: { buckets: { key: string; value: V }[][] }): Map<string, V> {
  return new Map(map.buckets.flat().map((entry) => [entry.key, entry.value]))
}

/** Canonical logical content of a state (hash maps sorted by key), for content comparison. */
function logicalContent(state: BrowserState): string {
  const sorted = (map: Map<string, unknown>) => [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return canonicalJson({
    tabs: sorted(mapOf(state.tabs)),
    headTabId: state.headTabId,
    activeTabId: state.activeTabId,
    entries: sorted(mapOf(state.entries)),
    archive: state.archive,
    counters: state.counters,
  })
}

function sameContent(a: BrowserState, b: BrowserState): boolean {
  return a === b || logicalContent(a) === logicalContent(b)
}

// ---------------------------------------------------------------------------
// Alternative sessions
// ---------------------------------------------------------------------------

/**
 * An independent alternative session: its own engine (own event 0 = the
 * verified fork state, own log) plus frozen lineage. Created only by
 * forkSession or openAlternativeSession.
 */
export class AlternativeSession {
  readonly lineage: ForkLineage
  readonly #engine: NavigationEngine

  constructor(token: symbol, engine: NavigationEngine, lineage: ForkLineage) {
    if (token !== CONSTRUCTION_TOKEN) {
      throw new TypeError('AlternativeSession instances are created by forkSession or openAlternativeSession')
    }
    this.#engine = engine
    this.lineage = lineage
    Object.freeze(this)
  }

  /** The alternative's own engine; dispatching here never affects the parent. */
  get engine(): NavigationEngine {
    return this.#engine
  }

  get state(): BrowserState {
    return this.#engine.state
  }

  get initialState(): BrowserState {
    return this.#engine.initialState
  }

  get initialStateDigest(): string {
    return this.#engine.initialStateDigest
  }

  /** The alternative's own (session-local) audit log. */
  get log(): readonly NavigationEvent[] {
    return this.#engine.log
  }

  dispatch(command: unknown): NavigationEvent {
    return this.#engine.dispatch(command)
  }

  /** JSON-compatible record: lineage plus an unchanged replay session. */
  capture(): AlternativeSessionRecord {
    return deepFreeze({ format: RECORD_FORMAT, formatVersion: 1, lineage: this.lineage, session: captureSession(this.#engine) })
  }

  /** Independently verifies the alternative's own history by replay (each event once; see engineTimeline). */
  verify(): ReplayResult {
    return engineTimeline(this.#engine).verify()
  }
}

// ---------------------------------------------------------------------------
// Lineage
// ---------------------------------------------------------------------------

/** Deterministic content fingerprint of a fork point (exported for tooling and tests; not a proof of identity). */
export function computeFingerprint(parent: ForkLineage['parent'], forkStateDigest: string, parentLineage: ForkLineage | null): string {
  return checksum({
    parentInitialStateDigest: parent.initialStateDigest,
    position: parent.position,
    prefixEventDigest: parent.prefixEventDigest,
    forkStateDigest,
    parentFingerprint: parentLineage?.fingerprint ?? null,
  })
}

/**
 * Structural and internal-consistency check of lineage data (e.g. imported
 * from storage). An empty result means well-formed and self-consistent; it
 * does NOT establish provenance, which needs the parent history (see
 * openAlternativeSession / verifyForkProvenance).
 */
export function validateLineage(value: unknown): string[] {
  if (!isJsonData(value)) return ['lineage is not JSON data']
  return lineageProblems(value, '', 0)
}

function lineageProblems(value: unknown, path: string, nesting: number): string[] {
  const at = (field: string) => `${path}${field}`
  if (!isRecord(value)) return [`${path || 'lineage'} is not an object`]
  if (nesting > MAX_LINEAGE_DEPTH) return [`${path} nests deeper than ${MAX_LINEAGE_DEPTH}`]
  const problems: string[] = []
  if (value.format !== LINEAGE_FORMAT || value.version !== 1) problems.push(`${at('format')} is not ${LINEAGE_FORMAT} version 1`)
  if (!isText(value.id)) problems.push(`${at('id')} must be 1-${MAX_TEXT} characters`)
  if (value.idSource !== 'CALLER' && value.idSource !== 'DERIVED') problems.push(`${at('idSource')} is invalid`)
  if (value.label !== null && !(typeof value.label === 'string' && value.label.length <= MAX_TEXT)) problems.push(`${at('label')} is invalid`)
  for (const field of ['fingerprint', 'forkStateDigest'] as const) {
    if (typeof value[field] !== 'string' || !DIGEST_PATTERN.test(value[field])) problems.push(`${at(field)} is not a digest`)
  }

  const parent = value.parent
  if (!isRecord(parent)) return [...problems, `${at('parent')} is not an object`]
  if (!(parent.id === null || isText(parent.id))) problems.push(`${at('parent.id')} is invalid`)
  for (const field of ['initialStateDigest', 'prefixEventDigest'] as const) {
    if (typeof parent[field] !== 'string' || !DIGEST_PATTERN.test(parent[field])) problems.push(`${at(`parent.${field}`)} is not a digest`)
  }
  const position = parent.position
  const eventCount = parent.eventCount
  if (!Number.isSafeInteger(position) || !Number.isSafeInteger(eventCount) || (position as number) < 0 || (position as number) > (eventCount as number)) {
    problems.push(`${at('parent.position')} must be an integer from 0 to parent.eventCount`)
  }
  if (!VERIFICATIONS.includes(parent.verification as ForkVerification)) problems.push(`${at('parent.verification')} is invalid`)
  else {
    const expected = parent.verification === 'FULL_SESSION' ? eventCount : position
    if (parent.verifiedThrough !== expected) problems.push(`${at('parent.verifiedThrough')} is inconsistent with ${String(parent.verification)}`)
  }
  if (position === 0 && parent.prefixEventDigest !== parent.initialStateDigest) {
    problems.push(`${at('parent.prefixEventDigest')} must equal parent.initialStateDigest at position 0`)
  }

  const parentLineage = value.parentLineage
  if (parentLineage === null) {
    if (value.depth !== 1) problems.push(`${at('depth')} must be 1 without a parent lineage`)
  } else {
    const nested = lineageProblems(parentLineage, at('parentLineage.'), nesting + 1)
    problems.push(...nested)
    if (isRecord(parentLineage)) {
      if (value.depth !== (parentLineage.depth as number) + 1) problems.push(`${at('depth')} must be parent depth + 1`)
      if (parent.id !== parentLineage.id) problems.push(`${at('parent.id')} must equal the parent lineage id`)
      if (parent.initialStateDigest !== parentLineage.forkStateDigest) problems.push(`${at('parent.initialStateDigest')} must equal the parent's fork state digest`)
    }
  }

  if (problems.length === 0) {
    const lineage = value as unknown as ForkLineage
    const fingerprint = computeFingerprint(lineage.parent, lineage.forkStateDigest, lineage.parentLineage)
    if (lineage.fingerprint !== fingerprint) problems.push(`${at('fingerprint')} does not match the fork point`)
    if (lineage.idSource === 'DERIVED' && lineage.id !== `fork-${lineage.fingerprint}`) problems.push(`${at('id')} is not the derived id`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// Sources and known histories
// ---------------------------------------------------------------------------

/** A verified, read-only view of one session history used for forking and comparison. */
interface KnownHistory {
  label: CommonAncestor['source']
  timeline: ReplayTimeline
  lineage: ForkLineage | null
  /** Live engine when the history came from one (its latest state needs no replay). */
  live: NavigationEngine | null
  /** Recorded event digests (read only up to positions verified by the timeline). */
  eventDigests: () => string[]
  initialState: BrowserState
  initialStateDigest: string
}

type SourceFailure = { code: ForkFailure['code']; message: string; replayFailure?: ReplayFailure; problems?: string[] }

function resolveHistory(source: unknown, label: CommonAncestor['source']): { ok: true; history: KnownHistory } | { ok: false; failure: SourceFailure } {
  let timeline: ReplayTimeline
  let lineage: ForkLineage | null = null
  let live: NavigationEngine | null = null
  let events: () => readonly unknown[]
  if (source instanceof AlternativeSession || source instanceof NavigationEngine) {
    const engine = source instanceof AlternativeSession ? source.engine : source
    const session = captureSession(engine)
    // Verified once per immutable log prefix and reused while the engine is unchanged.
    timeline = engineTimeline(engine)
    lineage = source instanceof AlternativeSession ? source.lineage : null
    live = engine
    events = () => session.events
  } else if (source instanceof ReplayTimeline) {
    timeline = source
    events = () => []
  } else if (isRecord(source) && source.format === RECORD_FORMAT) {
    const problems = validateLineage(source.lineage)
    if (problems.length > 0) return { ok: false, failure: { code: 'INVALID_LINEAGE', message: 'the alternative session record has invalid lineage', problems } }
    lineage = deepFreeze(JSON.parse(JSON.stringify(source.lineage)) as ForkLineage)
    timeline = new ReplayTimeline(source.session)
    const session = source.session
    events = () => (isRecord(session) && Array.isArray(session.events) ? session.events : [])
  } else {
    timeline = new ReplayTimeline(source)
    events = () => (isRecord(source) && Array.isArray(source.events) ? source.events : [])
  }
  const initial = timeline.stateAt(0)
  if (!initial.ok) return { ok: false, failure: { code: 'SOURCE_UNVERIFIED', message: initial.failure.message, replayFailure: initial.failure } }
  return {
    ok: true,
    history: {
      label,
      timeline,
      lineage,
      live,
      eventDigests: () => events().map((event) => (isRecord(event) && typeof event.eventDigest === 'string' ? event.eventDigest : '')),
      initialState: initial.state,
      initialStateDigest: initial.stateDigest,
    },
  }
}

// ---------------------------------------------------------------------------
// Forking
// ---------------------------------------------------------------------------

export type ForkResult = { ok: true; alternative: AlternativeSession } | { ok: false; failure: ForkFailure }

function optionsProblem(options: ForkOptions): string | null {
  if (!isRecord(options)) return 'options must be an object'
  const { verify, id, label, parentId } = options
  // Positions are validated separately (INVALID_POSITION), against the source's event count.
  if (verify !== undefined && !VERIFICATIONS.includes(verify as ForkVerification)) return 'verify must be FULL_SESSION or PREFIX'
  if (id !== undefined && !isText(id)) return `id must be 1-${MAX_TEXT} characters`
  if (label !== undefined && !(typeof label === 'string' && label.length <= MAX_TEXT)) return `label must be a string of at most ${MAX_TEXT} characters`
  if (parentId !== undefined && !isText(parentId)) return `parentId must be 1-${MAX_TEXT} characters`
  return null
}

/**
 * Creates an independent alternative session from a verified historical
 * position of `source` (an engine, an alternative session, a ReplayTimeline
 * (reusing its checkpoints) or a session / alternative-session record).
 *
 * verify FULL_SESSION (default): every source event and the footer must
 * verify, so an unverifiable suffix fails the fork. verify PREFIX: only the
 * initial state and events 1..position are verified, and the lineage
 * records exactly that. A source that cannot be verified is never partially
 * recovered here: use the recovery API explicitly.
 */
export function forkSession(source: unknown, options: ForkOptions = {}): ForkResult {
  const fail = (failure: ForkFailure): ForkResult => deepFreeze({ ok: false, failure })
  const problem = optionsProblem(options)
  if (problem) return fail({ code: 'INVALID_OPTIONS', message: problem })

  const resolved = resolveHistory(source, 'left')
  if (!resolved.ok) return fail(resolved.failure)
  const { timeline, lineage: parentLineage, initialStateDigest } = resolved.history
  const eventCount = timeline.length
  const position = options.position === undefined || options.position === 'latest' ? eventCount : options.position
  if (!Number.isSafeInteger(position) || position < 0 || position > eventCount) {
    return fail({ code: 'INVALID_POSITION', message: `position must be an integer from 0 to ${eventCount} or "latest"` })
  }

  const verification = options.verify ?? 'FULL_SESSION'
  if (verification === 'FULL_SESSION') {
    const full = timeline.verify()
    if (!full.ok) return fail({ code: 'SOURCE_UNVERIFIED', message: `the source session does not verify: ${full.failure.message}`, replayFailure: full.failure })
  }
  const at = timeline.stateAt(position)
  if (!at.ok) return fail({ code: 'SOURCE_UNVERIFIED', message: `the source prefix does not verify: ${at.failure.message}`, replayFailure: at.failure })

  const engine = new NavigationEngine(at.state)
  const parent: ForkLineage['parent'] = {
    id: parentLineage ? parentLineage.id : (options.parentId ?? null),
    initialStateDigest,
    position,
    prefixEventDigest: at.eventDigest,
    eventCount,
    verification,
    verifiedThrough: verification === 'FULL_SESSION' ? eventCount : position,
  }
  const fingerprint = computeFingerprint(parent, engine.initialStateDigest, parentLineage)
  const lineage: ForkLineage = deepFreeze({
    format: LINEAGE_FORMAT,
    version: 1,
    id: options.id ?? `fork-${fingerprint}`,
    idSource: options.id === undefined ? 'DERIVED' : 'CALLER',
    label: options.label ?? null,
    fingerprint,
    depth: parentLineage ? parentLineage.depth + 1 : 1,
    parent,
    forkStateDigest: engine.initialStateDigest,
    parentLineage,
  })
  return Object.freeze({ ok: true, alternative: new AlternativeSession(CONSTRUCTION_TOKEN, engine, lineage) })
}

// ---------------------------------------------------------------------------
// Provenance and reopening
// ---------------------------------------------------------------------------

/**
 * Checks that `childInitialState` really is the state of `parent` at the
 * lineage's fork position: same parent initial digest, verified prefix with
 * the recorded prefix digest, and identical state content.
 */
function provenanceProblem(childInitialState: BrowserState, lineage: ForkLineage, parent: KnownHistory): string | null {
  if (parent.initialStateDigest !== lineage.parent.initialStateDigest) return 'the parent has a different initial state'
  if (lineage.parent.position > parent.timeline.length) return 'the parent has fewer events than the fork position'
  const at = parent.timeline.stateAt(lineage.parent.position)
  if (!at.ok) return `the parent prefix does not verify: ${at.failure.code}`
  if (at.eventDigest !== lineage.parent.prefixEventDigest) return 'the parent prefix digest differs from the lineage'
  if (!sameContent(at.state, childInitialState)) return 'the parent state at the fork position differs from the alternative initial state'
  return null
}

/** Verifies an alternative's provenance against a supplied parent (engine, alternative, timeline or record). */
export function verifyForkProvenance(alternative: AlternativeSession, parent: unknown): { verified: boolean; reason: string } {
  const resolved = resolveHistory(parent, 'context:0')
  if (!resolved.ok) return { verified: false, reason: resolved.failure.message }
  const problem = provenanceProblem(alternative.initialState, alternative.lineage, resolved.history)
  return problem ? { verified: false, reason: problem } : { verified: true, reason: 'the fork state matches the parent at the fork position' }
}

export type OpenAlternativeResult =
  | { ok: true; alternative: AlternativeSession; recovery: RecoveryResult; provenance: 'VERIFIED' | 'UNVERIFIED' }
  | {
      ok: false
      code: 'INVALID_RECORD' | 'INVALID_LINEAGE' | 'NOT_RECOVERABLE' | 'LINEAGE_MISMATCH' | 'PROVENANCE_MISMATCH' | 'INVALID_PARENT'
      message: string
      problems?: string[]
      recovery?: RecoveryResult
    }

/**
 * Reopens a captured alternative session record through the recovery API
 * (diagnoseSession + resumeRecovered), keeping its own history and its
 * lineage. Only HEALTHY or FULLY_RECOVERED sessions are reopened; partial
 * recovery stays an explicit decision (use acceptPartialRecovery on
 * record.session). Provenance is VERIFIED only when the parent history is
 * supplied and matches; otherwise the lineage remains an UNVERIFIED claim.
 */
export function openAlternativeSession(record: unknown, options: { currentState?: unknown; parent?: unknown } = {}): OpenAlternativeResult {
  const fail = (code: Extract<OpenAlternativeResult, { ok: false }>['code'], message: string, extra: { problems?: string[]; recovery?: RecoveryResult } = {}): OpenAlternativeResult =>
    Object.freeze({ ok: false, code, message, ...extra })
  if (!isRecord(record) || record.format !== RECORD_FORMAT || record.formatVersion !== 1) {
    return fail('INVALID_RECORD', `not a ${RECORD_FORMAT} version 1 record`)
  }
  const problems = validateLineage(record.lineage)
  if (problems.length > 0) return fail('INVALID_LINEAGE', 'the lineage is malformed or inconsistent', { problems })
  const lineage = deepFreeze(JSON.parse(JSON.stringify(record.lineage)) as ForkLineage)

  const recovery = Object.hasOwn(options, 'currentState')
    ? diagnoseSession(record.session, { currentState: options.currentState })
    : diagnoseSession(record.session)
  if (recovery.status !== 'HEALTHY' && recovery.status !== 'FULLY_RECOVERED') {
    return fail('NOT_RECOVERABLE', `the session is ${recovery.status}; see recovery.report`, { recovery })
  }
  const engine = resumeRecovered(recovery)
  if (engine.initialStateDigest !== lineage.forkStateDigest) {
    return fail('LINEAGE_MISMATCH', 'the lineage describes a different fork state than the session starts from', { recovery })
  }

  let provenance: 'VERIFIED' | 'UNVERIFIED' = 'UNVERIFIED'
  if (options.parent !== undefined) {
    const parent = resolveHistory(options.parent, 'context:0')
    if (!parent.ok) return fail('INVALID_PARENT', parent.failure.message, { recovery })
    const problem = provenanceProblem(engine.initialState, lineage, parent.history)
    if (problem) return fail('PROVENANCE_MISMATCH', problem, { recovery })
    provenance = 'VERIFIED'
  }
  return Object.freeze({ ok: true, alternative: new AlternativeSession(CONSTRUCTION_TOKEN, engine, lineage), recovery, provenance })
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface ComparisonSide {
  source: unknown
  /** Position to compare (default: latest). */
  position?: number
}

export type CompareResult =
  | { ok: true; comparison: SessionComparison }
  | { ok: false; failure: { code: 'INVALID_POSITION' | 'INVALID_LINEAGE' | 'SOURCE_UNVERIFIED'; message: string; side: 'left' | 'right' | 'context'; replayFailure?: ReplayFailure } }

interface ResolvedSide {
  /** The object the caller supplied (used only for SAME_SOURCE identity). */
  source: unknown
  history: KnownHistory
  position: number
  state: BrowserState
  stateDigest: string
  verification: SideSummary['verification']
}

function stateAt(history: KnownHistory, position: number): { state: BrowserState; digest: string; eventDigest: string } | null {
  const result = history.timeline.stateAt(position)
  return result.ok ? { state: result.state, digest: result.stateDigest, eventDigest: result.eventDigest } : null
}

/** Length of the verified common prefix of two histories that start from identical content (-1 if they do not). */
function commonPrefix(a: KnownHistory, b: KnownHistory, limit: number): number {
  if (a === b) return limit
  if (a.initialStateDigest !== b.initialStateDigest || !sameContent(a.initialState, b.initialState)) return -1
  if (!stateAt(a, limit) || !stateAt(b, limit)) return -1
  const da = a.eventDigests()
  const db = b.eventDigests()
  let k = 0
  while (k < limit && da[k] !== undefined && da[k] !== '' && da[k] === db[k]) k++
  // Digests are not proof: confirm the claimed common state by content.
  const sa = stateAt(a, k)
  const sb = stateAt(b, k)
  return sa && sb && sameContent(sa.state, sb.state) ? k : 0
}

/** The side's history, then each verified ancestor reached through lineage anchors (newest first). */
function ancestryChain(side: ResolvedSide, known: KnownHistory[]): { history: KnownHistory; exit: number }[] {
  const chain = [{ history: side.history, exit: side.position }]
  let current = side.history
  let lineage = current.lineage
  for (let depth = 0; lineage && depth < MAX_LINEAGE_DEPTH; depth++) {
    const anchor = lineage.parent
    const parent = known.find((candidate) => candidate !== current && provenanceProblem(current.initialState, lineage!, candidate) === null)
    if (!parent) break
    chain.push({ history: parent, exit: anchor.position })
    current = parent
    lineage = parent.lineage ?? lineage.parentLineage
  }
  return chain
}

function findCommonAncestor(
  left: ResolvedSide,
  right: ResolvedSide,
  known: KnownHistory[],
): { common: { history: KnownHistory; position: number; basis: 'CONTENT_PREFIX' | 'LINEAGE' } | null; linked: boolean } {
  const leftChain = ancestryChain(left, known)
  const rightChain = ancestryChain(right, known)
  // Verified lineage links the sides when their chains pass through the same known history.
  const linked = leftChain.some((l) => rightChain.some((r) => r.history === l.history))
  for (const [i, l] of leftChain.entries()) {
    for (const [j, r] of rightChain.entries()) {
      const k = commonPrefix(l.history, r.history, Math.min(l.exit, r.exit))
      if (k >= 0) return { common: { history: l.history, position: k, basis: i === 0 && j === 0 ? 'CONTENT_PREFIX' : 'LINEAGE' }, linked }
    }
  }
  return { common: null, linked }
}

/** Both lineages claim the identical fork point and identical fork states. */
function claimsCommonFork(a: ForkLineage | null, b: ForkLineage | null): boolean {
  if (!a || !b) return false
  const anchor = (l: ForkLineage) => [l.parent.initialStateDigest, l.parent.position, l.parent.prefixEventDigest, l.forkStateDigest]
  return canonicalJson(anchor(a)) === canonicalJson(anchor(b))
}

function lineageAnchors(lineage: ForkLineage | null): ForkLineage['parent'][] {
  const anchors: ForkLineage['parent'][] = []
  for (let l = lineage, depth = 0; l && depth < MAX_LINEAGE_DEPTH; l = l.parentLineage, depth++) anchors.push(l.parent)
  return anchors
}

function unrelatedExplanation(left: ResolvedSide, right: ResolvedSide): string {
  const base = 'No verified common history was found: the sides do not start from identical content and no lineage anchor matched a known history. No identifiers are treated as shared; only identity-free content (URLs) is compared.'
  const rightAnchors = lineageAnchors(right.history.lineage)
  for (const a of lineageAnchors(left.history.lineage)) {
    const b = rightAnchors.find((anchor) => anchor.initialStateDigest === a.initialStateDigest)
    if (b) {
      return `${base} Both lineages name the same parent initial state (${a.initialStateDigest}), at positions ${a.position} and ${b.position}; supply that parent session in options.context to establish the shared prefix.`
    }
  }
  return base
}

function scopeWith(counters: IdCounters | null, side: 'left' | 'right') {
  const next: Record<IdKind, keyof IdCounters> = { tab: 'nextTabId', entry: 'nextEntryId', branch: 'nextBranchId' }
  return (kind: IdKind, id: string): ScopedId => {
    const n = parseId(id, kind)
    const scope: IdScope = counters && n !== null && n < counters[next[kind]] ? 'shared' : side
    return { scope, id }
  }
}

const key = (ref: ScopedId) => `${ref.scope}:${ref.id}`
const byNumber = (kind: IdKind) => (a: { id: string }, b: { id: string }) => (parseId(a.id, kind) ?? 0) - (parseId(b.id, kind) ?? 0)

function ringOrder(state: BrowserState): TabNode[] {
  const tabs = mapOf(state.tabs)
  const order: TabNode[] = []
  for (let id = state.headTabId; order.length < tabs.size; ) {
    const node = tabs.get(id)!
    order.push(node)
    id = node.nextId
  }
  return order
}

function tabView(node: TabNode, entries: Map<string, NavigationEntry>, scope: ReturnType<typeof scopeWith>): TabView {
  const { back, current, forward } = node.history
  const ids = [...back, current, ...[...forward].reverse()]
  return {
    currentUrl: entries.get(current)!.url,
    currentEntry: scope('entry', current),
    path: ids.map((id) => scope('entry', id)),
    pathUrls: ids.map((id) => entries.get(id)!.url),
    currentIndex: back.length,
    backCount: back.length,
    forwardCount: forward.length,
  }
}

function summarize(side: ResolvedSide, scope: ReturnType<typeof scopeWith>): SideSummary {
  const { state } = side
  const lineage = side.history.lineage
  return {
    position: side.position,
    eventCount: side.history.timeline.length,
    stateDigest: side.stateDigest,
    verification: side.verification,
    tabCount: state.tabs.size,
    entryCount: state.entries.size,
    branchCount: state.archive.length,
    activeTab: scope('tab', state.activeTabId),
    counters: { ...state.counters },
    lineage: lineage ? { id: lineage.id, depth: lineage.depth, fingerprint: lineage.fingerprint } : null,
  }
}

function resolveSide(input: unknown, label: 'left' | 'right'): { ok: true; side: ResolvedSide } | { ok: false; failure: Extract<CompareResult, { ok: false }>['failure'] } {
  const spec = isRecord(input) && Object.hasOwn(input, 'source') && !(input instanceof AlternativeSession) ? (input as unknown as ComparisonSide) : { source: input }
  const resolved = resolveHistory(spec.source, label)
  if (!resolved.ok) {
    const code = resolved.failure.code === 'INVALID_LINEAGE' ? 'INVALID_LINEAGE' : 'SOURCE_UNVERIFIED'
    return { ok: false, failure: { code, message: resolved.failure.message, side: label, replayFailure: resolved.failure.replayFailure } }
  }
  const history = resolved.history
  const length = history.timeline.length
  const position = spec.position ?? length
  if (!Number.isSafeInteger(position) || position < 0 || position > length) {
    return { ok: false, failure: { code: 'INVALID_POSITION', message: `position must be an integer from 0 to ${length}`, side: label } }
  }
  if (history.live && position === length) {
    const engine = history.live
    return { ok: true, side: { source: spec.source, history, position, state: engine.state, stateDigest: engine.log.at(-1)?.stateDigestAfter ?? engine.initialStateDigest, verification: 'LIVE_ENGINE' } }
  }
  const at = history.timeline.stateAt(position)
  if (!at.ok) return { ok: false, failure: { code: 'SOURCE_UNVERIFIED', message: at.failure.message, side: label, replayFailure: at.failure } }
  return { ok: true, side: { source: spec.source, history, position, state: at.state, stateDigest: at.stateDigest, verification: 'REPLAY_VERIFIED' } }
}

/**
 * Compares two sessions (engines, alternatives, timelines or records, each
 * at its latest or a selected verified position). Never modifies either.
 *
 * The deepest verified common history is located first: identical verified
 * starting content plus a shared event prefix (CONTENT_PREFIX), or a chain
 * of lineage anchors matched against known histories (the two sides and
 * `options.context`) with each fork state confirmed by content (LINEAGE).
 * Identifiers below the common ancestor's counters are `shared`; anything
 * allocated after divergence is scoped `left` or `right` and is never
 * matched by raw ID. Unrelated sessions get no shared identifiers.
 */
export function compareSessions(left: unknown, right: unknown, options: { context?: unknown[] } = {}): CompareResult {
  const l = resolveSide(left, 'left')
  if (!l.ok) return deepFreeze(l)
  const r = resolveSide(right, 'right')
  if (!r.ok) return deepFreeze(r)
  const known: KnownHistory[] = [l.side.history, r.side.history]
  for (const [index, source] of (options.context ?? []).entries()) {
    const resolved = resolveHistory(source, `context:${index}`)
    if (!resolved.ok) {
      return deepFreeze({ ok: false, failure: { code: 'SOURCE_UNVERIFIED', message: `context ${index}: ${resolved.failure.message}`, side: 'context', replayFailure: resolved.failure.replayFailure } })
    }
    known.push(resolved.history)
  }

  const { common, linked } = findCommonAncestor(l.side, r.side, known)
  const ancestorState = common ? stateAt(common.history, common.position) : null
  const sameSource = typeof l.side.source === 'object' && l.side.source !== null && l.side.source === r.side.source
  const ancestry = sameSource
    ? 'SAME_SOURCE'
    : linked
      ? 'VERIFIED_LINEAGE'
      : claimsCommonFork(l.side.history.lineage, r.side.history.lineage)
        ? 'CLAIMED_COMMON_FORK'
        : 'NOT_ESTABLISHED'
  const counters = ancestorState ? ancestorState.state.counters : null
  const leftScope = scopeWith(counters, 'left')
  const rightScope = scopeWith(counters, 'right')
  const lineageEqual = canonicalJson(l.side.history.lineage) === canonicalJson(r.side.history.lineage)

  const relationship: Relationship =
    common && ancestorState
      ? {
          kind: ancestry === 'NOT_ESTABLISHED' ? 'EQUIVALENT_CONTENT' : 'SHARED_HISTORY',
          basis: common.basis,
          ancestry,
          commonAncestor: { source: common.history.label, position: common.position, stateDigest: ancestorState.digest, counters: { ...ancestorState.state.counters } },
          lineageEqual,
          explanation:
            ancestry === 'NOT_ESTABLISHED'
              ? `Both histories begin with identical verified content and share their first ${common.position} event(s), but no shared source or lineage establishes common ancestry: equivalent content is not evidence of ancestry. Identifiers below that point denote content-identical objects, not proven shared instances.`
              : common.basis === 'CONTENT_PREFIX'
                ? `Both histories begin with identical verified content and share their first ${common.position} event(s) (ancestry: ${ancestry}). Identifiers that existed at that point are shared; later ones are scoped per side.`
                : `The sides share verified history through lineage: the common ancestor is position ${common.position} of the ${common.history.label} history, confirmed by comparing fork states by content.`,
        }
      : { kind: 'UNRELATED', basis: null, ancestry, commonAncestor: null, lineageEqual, explanation: unrelatedExplanation(l.side, r.side) }

  const leftEntries = mapOf(l.side.state.entries)
  const rightEntries = mapOf(r.side.state.entries)
  const ancestorEntries = ancestorState ? mapOf(ancestorState.state.entries) : new Map<string, NavigationEntry>()

  // Tabs
  const leftTabs = ringOrder(l.side.state)
  const rightTabs = ringOrder(r.side.state)
  const leftById = new Map(leftTabs.map((t) => [t.id as string, t]))
  const rightById = new Map(rightTabs.map((t) => [t.id as string, t]))
  const sharedTabIds = [...new Set([...leftTabs, ...rightTabs].map((t) => t.id as string))]
    .filter((id) => leftScope('tab', id).scope === 'shared')
    .sort((a, b) => byNumber('tab')({ id: a }, { id: b }))
  const tabs: TabComparison[] = []
  for (const id of sharedTabIds) {
    const lt = leftById.get(id)
    const rt = rightById.get(id)
    const lv = lt ? tabView(lt, leftEntries, leftScope) : null
    const rv = rt ? tabView(rt, rightEntries, rightScope) : null
    let shared: number | null = null
    if (lv && rv) {
      shared = 0
      while (shared < lv.path.length && shared < rv.path.length && key(lv.path[shared]!) === key(rv.path[shared]!)) shared++
    }
    tabs.push({
      tab: { scope: 'shared', id },
      presentIn: lv && rv ? 'both' : lv ? 'left' : 'right',
      left: lv,
      right: rv,
      sameCurrentEntry: lv && rv ? key(lv.currentEntry) === key(rv.currentEntry) : null,
      sharedPathLength: shared,
    })
  }
  for (const [side, list, entries, scope] of [['left', leftTabs, leftEntries, leftScope], ['right', rightTabs, rightEntries, rightScope]] as const) {
    for (const node of [...list].sort(byNumber('tab'))) {
      if (scope('tab', node.id).scope === 'shared') continue
      const view = tabView(node, entries, scope)
      tabs.push({ tab: { scope: side, id: node.id }, presentIn: side, left: side === 'left' ? view : null, right: side === 'right' ? view : null, sameCurrentEntry: null, sharedPathLength: null })
    }
  }

  // Entries
  const created = (entries: Map<string, NavigationEntry>, scope: ReturnType<typeof scopeWith>): EntrySummary[] =>
    [...entries.values()]
      .filter((e) => scope('entry', e.id).scope !== 'shared')
      .sort(byNumber('entry'))
      .map((e) => ({ entry: scope('entry', e.id), url: e.url, tab: scope('tab', e.tabId), parent: e.parentId === null ? null : scope('entry', e.parentId) }))
  const removed = (entries: Map<string, NavigationEntry>): ScopedId[] =>
    [...ancestorEntries.keys()].filter((id) => !entries.has(id)).sort((a, b) => byNumber('entry')({ id: a }, { id: b })).map((id) => ({ scope: 'shared', id }))
  const sharedEntryCount = [...leftEntries.keys()].filter((id) => leftScope('entry', id).scope === 'shared' && rightEntries.has(id)).length

  // Branches
  const ancestorBranches = new Map((ancestorState?.state.archive ?? []).map((b) => [b.id as string, canonicalJson(b)]))
  const leftBranches = new Map(l.side.state.archive.map((b) => [b.id as string, canonicalJson(b)]))
  const rightBranches = new Map(r.side.state.archive.map((b) => [b.id as string, canonicalJson(b)]))
  const sharedUnchanged: string[] = []
  const sharedChanged: string[] = []
  for (const [id, content] of ancestorBranches) {
    if (!leftBranches.has(id) || !rightBranches.has(id)) continue
    if (leftBranches.get(id) === content && rightBranches.get(id) === content) sharedUnchanged.push(id)
    else sharedChanged.push(id)
  }
  const createdBranches = (branches: Map<string, string>, scope: ReturnType<typeof scopeWith>) =>
    [...branches.keys()].filter((id) => scope('branch', id).scope !== 'shared').sort((a, b) => byNumber('branch')({ id: a }, { id: b })).map((id) => scope('branch', id))

  // Graph edges by scoped identity
  const edges = (entries: Map<string, NavigationEntry>, scope: ReturnType<typeof scopeWith>) =>
    new Set([...entries.values()].filter((e) => e.parentId !== null).map((e) => `${key(scope('entry', e.parentId!))}->${key(scope('entry', e.id))}`))
  const leftEdges = edges(leftEntries, leftScope)
  const rightEdges = edges(rightEntries, rightScope)

  const currentUrls = (tabsInOrder: TabNode[], entries: Map<string, NavigationEntry>) => [...new Set(tabsInOrder.map((t) => entries.get(t.history.current)!.url))].sort()
  const leftUrls = currentUrls(leftTabs, leftEntries)
  const rightUrls = currentUrls(rightTabs, rightEntries)
  const leftActive = leftScope('tab', l.side.state.activeTabId)
  const rightActive = rightScope('tab', r.side.state.activeTabId)

  const comparison: SessionComparison = {
    relationship,
    left: summarize(l.side, leftScope),
    right: summarize(r.side, rightScope),
    activeTab: { left: leftActive, right: rightActive, same: key(leftActive) === key(rightActive) },
    tabs,
    entries: {
      shared: sharedEntryCount,
      removedOnLeft: removed(leftEntries),
      removedOnRight: removed(rightEntries),
      createdLeft: created(leftEntries, leftScope),
      createdRight: created(rightEntries, rightScope),
    },
    branches: {
      sharedUnchanged: sharedUnchanged.sort((a, b) => byNumber('branch')({ id: a }, { id: b })),
      sharedChanged: sharedChanged.sort((a, b) => byNumber('branch')({ id: a }, { id: b })),
      removedOnLeft: [...ancestorBranches.keys()].filter((id) => !leftBranches.has(id)).sort((a, b) => byNumber('branch')({ id: a }, { id: b })),
      removedOnRight: [...ancestorBranches.keys()].filter((id) => !rightBranches.has(id)).sort((a, b) => byNumber('branch')({ id: a }, { id: b })),
      createdLeft: createdBranches(leftBranches, leftScope),
      createdRight: createdBranches(rightBranches, rightScope),
    },
    graph: {
      sharedEdges: [...leftEdges].filter((edge) => rightEdges.has(edge) && !edge.includes('left:') && !edge.includes('right:')).length,
      leftOnlyEdges: [...leftEdges].filter((edge) => !rightEdges.has(edge)).length,
      rightOnlyEdges: [...rightEdges].filter((edge) => !leftEdges.has(edge)).length,
    },
    currentUrls: { left: leftUrls, right: rightUrls, common: leftUrls.filter((url) => rightUrls.includes(url)) },
  }
  return deepFreeze({ ok: true, comparison })
}
