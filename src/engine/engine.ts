/**
 * Transactional navigation engine. Pure TypeScript: no React, DOM, timers,
 * randomness or I/O. Given the same initial state and command sequence it
 * always produces the same states and the same event log.
 *
 * Pipeline for every command (`applyCommand`):
 *   1. validate the existing state (structural invariants), unless it is a
 *      trusted state this module validated and froze itself (see below)
 *   2. parse and validate the command
 *   3. copy the state into a mutable candidate
 *   4. execute the command on the candidate
 *   5. validate the candidate (structural invariants + transition rules);
 *      this happens after every action, without exception
 *   6. commit the frozen candidate only if valid; otherwise keep the old state
 * `NavigationEngine.dispatch` then records the attempt in the event log (7).
 */
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type {
  Command,
  CommandType,
  NavigationEvent,
  NoopReason,
  Outcome,
  ReasonCode,
  RejectionReason,
  ValidationReport,
  Violation,
} from '../types/events'
import type { ArchivedBranch, NavigationEntry } from '../types/history'
import { NEW_TAB_URL } from '../utils/constants'
import { deepFreeze, formatEntryId, formatTabId, isBranchId, isTabId, normalizeUrl } from '../utils/helpers'
import { discardBranchesOfTab, restoreBranch } from './branchManager'
import { checksum, checksumOfText, computeEventDigest, stateDigest } from './digest'
import { EventLog, copyCommand } from './eventLog'
import { cloneHashMap, createHashMap, hashMapGet, hashMapHas, hashMapSet } from './hashMap'
import { createEntry, discardHistory, goBack, goForward, visit } from './history'
import { getTab, ringAppend, ringRemove } from './tabCycle'
import { validateState, validateTransition } from './validator'

// ---------------------------------------------------------------------------
// Trusted states
// ---------------------------------------------------------------------------

/**
 * States this module built and checked itself: a committed candidate
 * (structurally valid, matching the transition rules, then deep-frozen) or
 * the private copy made by `adoptState` (validated after copying, then
 * deep-frozen). Membership is by object identity in a module-private
 * WeakSet that only `trust` (also private) adds to. A frozen or
 * content-identical object built anywhere else is never trusted and is
 * always validated in full. A trusted state cannot change (it is
 * transitively frozen), so its earlier validation stays true.
 */
const trustedStates = new WeakSet<object>()

function trust(state: BrowserState): BrowserState {
  trustedStates.add(state)
  return state
}

/** True only for a deep-frozen state this module validated and built itself (see trustedStates). */
export function isTrustedState(state: unknown): boolean {
  return typeof state === 'object' && state !== null && trustedStates.has(state)
}

// ---------------------------------------------------------------------------
// State construction
// ---------------------------------------------------------------------------

/** One tab (`tab-1`) showing the new-tab page (`entry-1`). */
export function createInitialState(): BrowserState {
  const tabId = formatTabId(1)
  const entryId = formatEntryId(1)
  const tabs = createHashMap<TabNode>()
  hashMapSet(tabs, tabId, { id: tabId, prevId: tabId, nextId: tabId, history: { back: [], current: entryId, forward: [] } })
  const entries = createHashMap<NavigationEntry>()
  hashMapSet(entries, entryId, { id: entryId, tabId, url: NEW_TAB_URL, parentId: null })
  return {
    tabs,
    headTabId: tabId,
    activeTabId: tabId,
    entries,
    archive: [],
    counters: { nextTabId: 2, nextEntryId: 2, nextBranchId: 1 },
  }
}

/**
 * Deep, unfrozen copy of a state. O(T + E + B + bucket count). Only known
 * fields are copied, so the copy shares no object with the original even if
 * the original carries unexpected extra properties.
 */
export function cloneState(state: BrowserState): BrowserState {
  return {
    tabs: cloneHashMap(state.tabs, cloneTabNode),
    headTabId: state.headTabId,
    activeTabId: state.activeTabId,
    entries: cloneHashMap(state.entries, (entry) => ({
      id: entry.id,
      tabId: entry.tabId,
      url: entry.url,
      parentId: entry.parentId,
    })),
    archive: state.archive.map((branch) => ({
      id: branch.id,
      tabId: branch.tabId,
      forkEntryId: branch.forkEntryId,
      replacedByEntryId: branch.replacedByEntryId,
      entryIds: [...branch.entryIds],
    })),
    counters: {
      nextTabId: state.counters.nextTabId,
      nextEntryId: state.counters.nextEntryId,
      nextBranchId: state.counters.nextBranchId,
    },
  }
}

function cloneTabNode(node: TabNode): TabNode {
  return {
    id: node.id,
    prevId: node.prevId,
    nextId: node.nextId,
    history: { back: [...node.history.back], current: node.history.current, forward: [...node.history.forward] },
  }
}

/**
 * The mutable candidate a command is executed on.
 *
 * For a trusted state (structural sharing): the entry map's frozen bucket
 * arrays, bucket entries and navigation entries, and the archived
 * branches, are shared with the trusted state. Commands add, remove and
 * replace these records but never modify them in place: the hash map
 * copies a frozen bucket before writing to it (copy-on-write), and a stray
 * in-place write to a shared record throws (it is frozen), so the command
 * is rejected (EXECUTION_ERROR) instead of reaching either state. Every
 * other container a command may modify is copied: the entry map's bucket
 * list, the whole tab map with every tab node and its history stacks, the
 * archive array and the counters. O(T + L + bucket count + B) pointer
 * copies: no entry, bucket or branch is allocated until it changes.
 *
 * Any other state is copied in full (cloneState), sharing nothing.
 */
function deriveCandidate(state: BrowserState): BrowserState {
  if (!trustedStates.has(state)) return cloneState(state)
  return {
    tabs: cloneHashMap(state.tabs, cloneTabNode),
    headTabId: state.headTabId,
    activeTabId: state.activeTabId,
    entries: { buckets: [...state.entries.buckets], size: state.entries.size },
    archive: [...state.archive],
    counters: {
      nextTabId: state.counters.nextTabId,
      nextEntryId: state.counters.nextEntryId,
      nextBranchId: state.counters.nextBranchId,
    },
  }
}

// ---------------------------------------------------------------------------
// Digest of trusted states
// ---------------------------------------------------------------------------

const json = JSON.stringify

function entryText(entry: NavigationEntry): string {
  return `{"id":${json(entry.id)},"parentId":${entry.parentId === null ? 'null' : json(entry.parentId)},"tabId":${json(entry.tabId)},"url":${json(entry.url)}}`
}

function branchText(branch: ArchivedBranch): string {
  return `{"entryIds":[${branch.entryIds.map((id) => json(id)).join(',')}],"forkEntryId":${json(branch.forkEntryId)},"id":${json(branch.id)},"replacedByEntryId":${json(branch.replacedByEntryId)},"tabId":${json(branch.tabId)}}`
}

const ids = (list: readonly string[]) => list.map((id) => json(id)).join(',')

function tabText(node: TabNode): string {
  const { back, current, forward } = node.history
  return `{"history":{"back":[${ids(back)}],"current":${json(current)},"forward":[${ids(forward)}]},"id":${json(node.id)},"nextId":${json(node.nextId)},"prevId":${json(node.prevId)}}`
}

/** `[key,value]` texts of a hash map, sorted by key (the order stateDigest uses). */
function sortedPairTexts<V>(buckets: readonly (readonly { key: string; value: V }[])[], text: (value: V) => string): string {
  const pairs: { key: string; value: V }[] = []
  for (const bucket of buckets) for (const entry of bucket) pairs.push(entry)
  pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return pairs.map((pair) => `[${json(pair.key)},${text(pair.value)}]`).join(',')
}

/**
 * stateDigest(state) for a trusted state, computed without the generic
 * canonical serializer. Trusted states have exactly the known shape (they
 * are built by this module, never with extra properties), so writing their
 * canonical JSON directly in sorted-key order yields byte-identical text
 * and therefore the identical digest. (Caching the text of shared records
 * was measured and rejected: about 10% faster, but it retained roughly 60%
 * more memory per engine.) Any other state uses the generic stateDigest.
 */
function digestOf(state: BrowserState): string {
  if (!trustedStates.has(state)) return stateDigest(state)
  const { counters } = state
  return checksumOfText(
    `{"activeTabId":${json(state.activeTabId)},"archive":[${state.archive.map(branchText).join(',')}],` +
      `"counters":{"nextBranchId":${json(counters.nextBranchId)},"nextEntryId":${json(counters.nextEntryId)},"nextTabId":${json(counters.nextTabId)}},` +
      `"entries":[${sortedPairTexts(state.entries.buckets, entryText)}],"headTabId":${json(state.headTabId)},"tabs":[${sortedPairTexts(state.tabs.buckets, tabText)}]}`,
  )
}

/** Digest of a state: identical to stateDigest, faster for trusted states. */
export function engineStateDigest(state: BrowserState): string {
  return digestOf(state)
}

// ---------------------------------------------------------------------------
// Command parsing
// ---------------------------------------------------------------------------

const COMMAND_TYPES: readonly CommandType[] = [
  'VISIT',
  'BACK',
  'FORWARD',
  'OPEN_TAB',
  'CLOSE_TAB',
  'SWITCH_TAB',
  'NEXT_TAB',
  'PREVIOUS_TAB',
  'RESTORE_BRANCH',
]

export type ParseResult =
  | { ok: true; command: Command }
  | { ok: false; reason: RejectionReason; commandType: CommandType | null }

const MALFORMED: ParseResult = { ok: false, reason: 'MALFORMED_COMMAND', commandType: null }

/**
 * Validates untrusted input and returns a normalized command (URLs trimmed,
 * OPEN_TAB given an explicit URL). Only own properties are read; inherited
 * and unknown extra properties are ignored. Never throws: input whose
 * properties cannot be read is MALFORMED_COMMAND.
 */
export function parseCommand(input: unknown): ParseResult {
  try {
    return parseFields(input)
  } catch {
    return MALFORMED
  }
}

function parseFields(input: unknown): ParseResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return MALFORMED
  const own = (key: string): unknown => (Object.hasOwn(input, key) ? (input as Record<string, unknown>)[key] : undefined)
  const raw = { type: own('type'), url: own('url'), tabId: own('tabId'), branchId: own('branchId') }
  if (typeof raw.type !== 'string') return MALFORMED
  const type = COMMAND_TYPES.find((known) => known === raw.type)
  if (type === undefined) return { ok: false, reason: 'UNKNOWN_COMMAND_TYPE', commandType: null }

  const fail = (reason: RejectionReason): ParseResult => ({ ok: false, reason, commandType: type })
  switch (type) {
    case 'VISIT': {
      const url = normalizeUrl(raw.url)
      return url === null ? fail('INVALID_URL') : { ok: true, command: { type, url } }
    }
    case 'OPEN_TAB': {
      const url = raw.url === undefined ? NEW_TAB_URL : normalizeUrl(raw.url)
      return url === null ? fail('INVALID_URL') : { ok: true, command: { type, url } }
    }
    case 'CLOSE_TAB':
      if (raw.tabId === undefined) return { ok: true, command: { type } }
      return isTabId(raw.tabId) ? { ok: true, command: { type, tabId: raw.tabId } } : fail('INVALID_TAB_ID')
    case 'SWITCH_TAB':
      return isTabId(raw.tabId) ? { ok: true, command: { type, tabId: raw.tabId } } : fail('INVALID_TAB_ID')
    case 'RESTORE_BRANCH':
      return isBranchId(raw.branchId) ? { ok: true, command: { type, branchId: raw.branchId } } : fail('INVALID_BRANCH_ID')
    case 'BACK':
    case 'FORWARD':
    case 'NEXT_TAB':
    case 'PREVIOUS_TAB':
      return { ok: true, command: { type } }
  }
}

// ---------------------------------------------------------------------------
// Execution (mutates the candidate)
// ---------------------------------------------------------------------------

export type ExecutionResult =
  | { kind: 'applied'; target: TabId }
  | { kind: 'noop'; reason: NoopReason; target: TabId }
  | { kind: 'rejected'; reason: RejectionReason; target: TabId | null }

export type Executor = (candidate: BrowserState, command: Command) => ExecutionResult

/** Executes a parsed command on a candidate state, mutating it in place. */
export function executeCommand(state: BrowserState, command: Command): ExecutionResult {
  const active = getTab(state.tabs, state.activeTabId)

  switch (command.type) {
    case 'VISIT':
      return { ...visit(state, active, command.url), target: active.id }
    case 'BACK':
      return { ...goBack(active), target: active.id }
    case 'FORWARD':
      return { ...goForward(active), target: active.id }

    case 'OPEN_TAB': {
      const id = formatTabId(state.counters.nextTabId++)
      const current = createEntry(state, id, command.url ?? NEW_TAB_URL, null)
      ringAppend(state.tabs, state.headTabId, { id, prevId: id, nextId: id, history: { back: [], current, forward: [] } })
      state.activeTabId = id
      return { kind: 'applied', target: id }
    }

    case 'CLOSE_TAB': {
      const id = command.tabId ?? state.activeTabId
      const node = hashMapGet(state.tabs, id)
      if (!node) return { kind: 'rejected', reason: 'UNKNOWN_TAB', target: id }
      if (state.tabs.size === 1) return { kind: 'rejected', reason: 'CANNOT_CLOSE_LAST_TAB', target: id }
      if (state.activeTabId === id) {
        // Activate the tab to the right; if this is the rightmost tab, the one to the left.
        state.activeTabId = node.nextId !== state.headTabId ? node.nextId : node.prevId
      }
      if (state.headTabId === id) state.headTabId = node.nextId
      ringRemove(state.tabs, id)
      discardHistory(state, node)
      discardBranchesOfTab(state, id)
      return { kind: 'applied', target: id }
    }

    case 'SWITCH_TAB':
      if (!hashMapHas(state.tabs, command.tabId)) return { kind: 'rejected', reason: 'UNKNOWN_TAB', target: command.tabId }
      if (command.tabId === state.activeTabId) return { kind: 'noop', reason: 'TAB_ALREADY_ACTIVE', target: command.tabId }
      state.activeTabId = command.tabId
      return { kind: 'applied', target: command.tabId }

    case 'NEXT_TAB':
    case 'PREVIOUS_TAB': {
      if (state.tabs.size === 1) return { kind: 'noop', reason: 'SINGLE_TAB_CYCLE', target: active.id }
      state.activeTabId = command.type === 'NEXT_TAB' ? active.nextId : active.prevId
      return { kind: 'applied', target: state.activeTabId }
    }

    case 'RESTORE_BRANCH': {
      const branch = state.archive.find((candidate) => candidate.id === command.branchId)
      if (!branch) return { kind: 'rejected', reason: 'UNKNOWN_BRANCH', target: active.id }
      if (branch.tabId !== active.id) return { kind: 'rejected', reason: 'BRANCH_NOT_IN_ACTIVE_TAB', target: active.id }
      restoreBranch(state, active, branch)
      return { kind: 'applied', target: active.id }
    }
  }
}

// ---------------------------------------------------------------------------
// Transaction
// ---------------------------------------------------------------------------

export interface TransitionResult {
  /** The committed state: a new frozen state if applied, otherwise the input state object. */
  state: BrowserState
  commandType: CommandType | null
  outcome: Outcome
  reason: ReasonCode | null
  target: TabId | null
  validation: ValidationReport
}

/**
 * Applies one command transactionally. Never mutates `state` and never
 * throws for any input. `execute` is injectable so that the validation
 * layer can be tested against faulty executors.
 */
export function applyCommand(state: BrowserState, input: unknown, execute: Executor = executeCommand): TransitionResult {
  const parsed = parseCommand(input)
  const commandType = parsed.ok ? parsed.command.type : parsed.commandType
  const unchanged = (
    outcome: Outcome,
    reason: ReasonCode,
    target: TabId | null,
    validation: ValidationReport,
  ): TransitionResult => ({ state, commandType, outcome, reason, target, validation })

  // 1. Existing state. A corrupted state is reported as such and left untouched.
  //    A trusted state was validated when it was built and cannot have changed.
  const preViolations = trustedStates.has(state) ? [] : validateState(state)
  if (preViolations.length > 0) {
    return unchanged('rejected', 'CORRUPTED_STATE', null, { preState: 'invalid', candidate: 'not-evaluated', violations: preViolations })
  }
  const notEvaluated: ValidationReport = { preState: 'valid', candidate: 'not-evaluated', violations: [] }

  // 2. Command.
  if (!parsed.ok) return unchanged('rejected', parsed.reason, null, notEvaluated)
  const { command } = parsed

  // 3-4. Candidate and execution.
  const candidate = deriveCandidate(state)
  let result: ExecutionResult
  try {
    result = execute(candidate, command)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const violation: Violation = { kind: 'transition', code: 'EXECUTOR_THREW', message }
    return unchanged('rejected', 'EXECUTION_ERROR', null, { preState: 'valid', candidate: 'invalid', violations: [violation] })
  }
  if (result.kind === 'rejected') return unchanged('rejected', result.reason, result.target, notEvaluated)

  // 5. Structural invariants (applied only; a no-op must leave the candidate
  //    equal to the valid pre-state), then transition rules.
  let violations = result.kind === 'applied' ? validateState(candidate) : []
  if (violations.length === 0) violations = validateTransition(state, candidate, command)
  if (violations.length > 0) {
    return unchanged('rejected', 'INVARIANT_VIOLATION', result.target, { preState: 'valid', candidate: 'invalid', violations })
  }

  // 6. Commit.
  const valid: ValidationReport = { preState: 'valid', candidate: 'valid', violations: [] }
  if (result.kind === 'noop') return unchanged('noop', result.reason, result.target, valid)
  // Only the built-in executor's results become trusted: an injected executor
  // could insert a frozen object with mutable contents, which deepFreeze skips.
  const committed = deepFreeze(candidate)
  if (execute === executeCommand) trust(committed)
  return { state: committed, commandType, outcome: 'applied', reason: null, target: result.target, validation: valid }
}

// ---------------------------------------------------------------------------
// Engine with audit log
// ---------------------------------------------------------------------------

function tabIdOrNull(value: unknown): TabId | null {
  return isTabId(value) ? value : null
}

/** Thrown by the NavigationEngine constructor when given a structurally invalid state. */
export class InvalidStateError extends Error {
  readonly violations: readonly Violation[]

  constructor(violations: Violation[]) {
    super(`invalid navigation state (${violations.length} violation(s), first: ${violations[0]?.code ?? 'unknown'})`)
    this.name = 'InvalidStateError'
    this.violations = deepFreeze([...violations])
  }
}

/**
 * Takes ownership of an externally supplied state: validates it as given,
 * deep-copies it, validates the copy (the object actually kept) and freezes
 * the copy. The caller's object is never retained, mutated or frozen.
 */
export function adoptState(input: BrowserState): BrowserState {
  const supplied = validateState(input)
  if (supplied.length > 0) throw new InvalidStateError(supplied)
  let copy: BrowserState
  try {
    copy = cloneState(input)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new InvalidStateError([{ kind: 'structural', code: 'MALFORMED_STATE', message: `state could not be copied: ${message}` }])
  }
  const copied = validateState(copy)
  if (copied.length > 0) throw new InvalidStateError(copied)
  return trust(deepFreeze(copy))
}

/** Position of a step within a session: what the engine knows before applying the command. */
export interface StepContext {
  /** Sequence number the new event will get (1-based). */
  seq: number
  /** stateDigest() of the state the command is applied to. */
  stateDigest: string
  /** eventDigest of the previous event, or the initial state digest for the first event. */
  previousEventDigest: string
}

export interface StepResult {
  state: BrowserState
  stateDigest: string
  /** The deep-frozen audit event for this step. */
  event: NavigationEvent
}

/**
 * One audited step: snapshots the input, applies it transactionally and
 * builds the event. Pure and deterministic. It is the single implementation
 * used both by `NavigationEngine.dispatch` and by replay, so a replayed event
 * is produced by exactly the same code as the recorded one.
 */
export function recordStep(state: BrowserState, context: StepContext, input: unknown): StepResult {
  const command = copyCommand(input)
  const result = applyCommand(state, command)
  const digestAfter = result.state === state ? context.stateDigest : digestOf(result.state)
  const content = {
    seq: context.seq,
    commandType: result.commandType,
    command,
    tabs: {
      activeBefore: tabIdOrNull(state.activeTabId),
      target: result.target,
      activeAfter: tabIdOrNull(result.state.activeTabId),
    },
    outcome: result.outcome,
    reason: result.reason,
    validation: result.validation,
    stateDigestBefore: context.stateDigest,
    stateDigestAfter: digestAfter,
    commandDigest: checksum(command),
  }
  const event: NavigationEvent = { ...content, eventDigest: computeEventDigest(content, context.previousEventDigest) }
  return { state: result.state, stateDigest: digestAfter, event: deepFreeze(event) }
}

export class NavigationEngine {
  readonly #initialState: BrowserState
  readonly #initialStateDigest: string
  #state: BrowserState
  #digest: string
  #lastEventDigest: string
  readonly #log = new EventLog()

  /**
   * Starts from a fresh initial state, or from a private frozen copy of
   * `initialState`. A supplied state must be structurally valid; otherwise
   * an InvalidStateError is thrown. There is deliberately no way to start an
   * engine from a corrupted state: `applyCommand` (a pure function) is the
   * entry point for exercising corrupted states.
   *
   * The starting state is kept as the session's initial snapshot (see
   * `initialState`) before any command runs.
   */
  constructor(initialState?: BrowserState) {
    this.#initialState = adoptState(initialState === undefined ? createInitialState() : initialState)
    this.#initialStateDigest = digestOf(this.#initialState)
    this.#state = this.#initialState
    this.#digest = this.#initialStateDigest
    this.#lastEventDigest = this.#initialStateDigest
  }

  get state(): BrowserState {
    return this.#state
  }

  /** The deep-frozen state the engine started from, before any command (event 0). */
  get initialState(): BrowserState {
    return this.#initialState
  }

  get initialStateDigest(): string {
    return this.#initialStateDigest
  }

  /** Every attempted command in dispatch order. */
  get log(): readonly NavigationEvent[] {
    return this.#log.events
  }

  /**
   * Applies a command (validated at runtime, so any value is accepted) and
   * logs the attempt. The input is snapshotted first and the snapshot is both
   * executed and logged, so replaying the logged command reproduces the
   * outcome exactly.
   */
  dispatch(input: unknown): NavigationEvent {
    return this.dispatchIf(input, () => true)!
  }

  /**
   * Computes the next step exactly like `dispatch`, then commits it (state,
   * digests, log) only if `accept(event)` returns true. Otherwise, or if
   * `accept` throws, the engine is left exactly as it was and nothing is
   * logged. The step is always computed by the engine from its own state:
   * `accept` can only decline it, never supply or alter a state or event.
   * Verified replay uses this to build a resumable engine in the same pass
   * that verifies a recorded session.
   */
  dispatchIf(input: unknown, accept: (event: NavigationEvent) => boolean): NavigationEvent | null {
    const step = recordStep(
      this.#state,
      { seq: this.#log.size + 1, stateDigest: this.#digest, previousEventDigest: this.#lastEventDigest },
      input,
    )
    if (accept(step.event) !== true) return null
    this.#state = step.state
    this.#digest = step.stateDigest
    this.#lastEventDigest = step.event.eventDigest
    this.#log.append(step.event)
    return step.event
  }
}
