import { describe, expect, it } from 'vitest'
import { checksum, stateDigest } from '../engine/digest'
import { NavigationEngine, cloneState } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { getNavigationGraph } from '../engine/queries'
import {
  ENGINE_SEMANTICS_VERSION,
  REPLAY_FORMAT_VERSION,
  REPLAY_SESSION_FORMAT,
  ReplayTimeline,
  captureSession,
  getInitialState,
  getNavigationGraphAt,
  getStateAt,
  replaySession,
  verifySession,
} from '../engine/replay'
import type { BrowserState } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import type { ReplayFailure, ReplaySession } from '../types/replay'

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const D = 'https://d.test/'
const E = 'https://e.test/'

/** Every command type, sibling and nested restoration, no-ops, rejections and malformed input. */
const SCRIPT: unknown[] = [
  { type: 'VISIT', url: A },
  { type: 'VISIT', url: B },
  { type: 'VISIT', url: C },
  { type: 'BACK' },
  { type: 'VISIT', url: D }, // branch-1: fork B, [C]
  { type: 'BACK' },
  { type: 'BACK' },
  { type: 'VISIT', url: E }, // branch-2: fork A, [B, D]
  { type: 'RESTORE_BRANCH', branchId: 'branch-1' }, // nested: fork B lies in branch-2
  { type: 'RESTORE_BRANCH', branchId: 'branch-2' }, // sibling switch
  { type: 'FORWARD' }, // no-op
  { type: 'VISIT', url: '' }, // rejected
  { type: 'OPEN_TAB', url: A },
  { type: 'VISIT', url: B },
  { type: 'SWITCH_TAB', tabId: 'tab-1' },
  { type: 'NEXT_TAB' },
  { type: 'PREVIOUS_TAB' },
  { type: 'SWITCH_TAB', tabId: 'tab-1' }, // no-op
  { type: 'CLOSE_TAB', tabId: 'tab-2' },
  { type: 'CLOSE_TAB' }, // rejected: last tab
  { type: 'RESTORE_BRANCH', branchId: 'branch-99' }, // rejected
  null, // malformed
  JSON.parse('{"__proto__":{"type":"BACK"}}') as unknown, // malformed, own __proto__ key
  { get type(): string { throw new Error('hostile getter') } }, // malformed, logged as null
  { type: 'RELOAD' }, // unknown type
]

/** Runs the script, recording the live state after every command as the independent expectation. */
function record(commands: unknown[] = SCRIPT, initial?: BrowserState) {
  const engine = new NavigationEngine(initial)
  const states: BrowserState[] = [engine.state]
  for (const command of commands) {
    engine.dispatch(command)
    states.push(engine.state)
  }
  return { engine, states, session: captureSession(engine) }
}

function failure(result: { ok: true } | { ok: false; failure: ReplayFailure }): ReplayFailure {
  if (result.ok) throw new Error('expected a replay failure, got success')
  return result.failure
}

/** A mutable JSON copy of a session for tampering tests. */
function editable(session: ReplaySession): ReplaySession & { events: NavigationEvent[] } {
  return JSON.parse(JSON.stringify(session)) as ReplaySession & { events: NavigationEvent[] }
}

/** Recomputes the command digest after tampering with a command (simulating a consistent forger). */
function resealCommand(event: NavigationEvent): void {
  ;(event as { commandDigest: string }).commandDigest = checksum(event.command)
}

describe('initial-state capture and session format', () => {
  it('captures a versioned, JSON-compatible, frozen session', () => {
    const { engine, session } = record()
    expect(session.format).toBe(REPLAY_SESSION_FORMAT)
    expect(session.formatVersion).toBe(REPLAY_FORMAT_VERSION)
    expect(session.semanticsVersion).toBe(ENGINE_SEMANTICS_VERSION)
    expect(session.eventCount).toBe(SCRIPT.length)
    expect(session.events).toEqual(engine.log)
    expect(session.initialStateDigest).toBe(stateDigest(session.initialState))
    expect(session.finalEventDigest).toBe(engine.log.at(-1)!.eventDigest)
    expect(JSON.parse(JSON.stringify(session))).toEqual(session)
    expect(Object.isFrozen(session)).toBe(true)
    expect(Object.isFrozen(session.initialState.counters)).toBe(true)
  })

  it('keeps the initial state as it was before any command ran', () => {
    const { engine, states } = record()
    expect(engine.initialState).toBe(states[0])
    expect(engine.initialStateDigest).toBe(stateDigest(states[0]!))
    expect(captureSession(engine).initialState).toEqual(new NavigationEngine().state)
  })

  it('captures an independently owned copy of a custom initial state', () => {
    const custom = cloneState(record(SCRIPT.slice(0, 10)).engine.state) // has tabs, histories and branches
    const engine = new NavigationEngine(custom)
    hashMapGet(custom.entries, 'entry-2')!.url = 'https://mutated.test/'
    custom.counters.nextBranchId = 1
    const session = captureSession(engine)
    expect(hashMapGet(session.initialState.entries, 'entry-2')!.url).toBe(A)
    expect(session.initialState.counters.nextBranchId).toBe(5)
    expect(session.initialState.archive.length).toBeGreaterThan(0)
  })

  it('chains event digests from the initial state digest', () => {
    const { engine } = record(SCRIPT.slice(0, 3))
    const log = engine.log
    expect(new Set(log.map((e) => e.eventDigest)).size).toBe(3)
    expect(log[0]!.commandDigest).toBe(checksum(log[0]!.command))
  })
})

describe('replaying a session', () => {
  it('replays an empty session to the initial state', () => {
    const { session, states } = record([])
    const result = replaySession(session)
    expect(result.ok && result.position).toBe(0)
    expect(result.ok && result.state).toEqual(states[0])
    expect(failure(getStateAt(session, 1)).code).toBe('INVALID_POSITION')
  })

  it('reconstructs the exact state after every event of a known sequence', () => {
    const { session, states } = record()
    for (let position = 0; position <= SCRIPT.length; position++) {
      const result = getStateAt(session, position)
      if (!result.ok) throw new Error(`position ${position}: ${result.failure.code} ${result.failure.message}`)
      expect(result.position).toBe(position)
      expect(result.state).toEqual(states[position])
      expect(result.stateDigest).toBe(stateDigest(states[position]!))
      expect(Object.isFrozen(result.state)).toBe(true)
    }
  })

  it('replays from a custom initial state with existing tabs and branches', () => {
    const custom = record(SCRIPT.slice(0, 13)).engine.state
    const { session, states } = record(SCRIPT.slice(13), custom)
    expect(getInitialState(session)).toMatchObject({ ok: true, position: 0, state: states[0] })
    const result = replaySession(session)
    expect(result.ok && result.state).toEqual(states.at(-1))
    expect(result.ok && result.state.counters).toEqual(states.at(-1)!.counters)
  })

  it('verifies a session after a JSON round trip', () => {
    const { session } = record()
    expect(verifySession(JSON.parse(JSON.stringify(session)) as unknown)).toMatchObject({ ok: true, position: SCRIPT.length })
  })

  it('replays a live (not JSON round-tripped) session whose command contained -0', () => {
    const engine = new NavigationEngine()
    engine.dispatch({ type: 'VISIT', url: -0 })
    expect(Object.is((engine.log[0]!.command as { url: number }).url, 0)).toBe(true)
    expect(replaySession(captureSession(engine)).ok).toBe(true)
  })

  it('returns the historical navigation graph through the existing query API', () => {
    const { session, states } = record()
    for (const position of [0, 8, 9, 13, SCRIPT.length]) {
      const result = getNavigationGraphAt(session, position, 'tab-1')
      expect(result.ok && result.graph).toEqual(getNavigationGraph(states[position]!, 'tab-1'))
    }
    expect(getNavigationGraphAt(session, 14, 'tab-2')).toMatchObject({ ok: true, graph: { tabId: 'tab-2' } })
    expect(getNavigationGraphAt(session, 0, 'tab-2')).toMatchObject({ ok: true, graph: null })
  })

  it.each([[-1], [1.5], [Number.NaN], [SCRIPT.length + 1], ['3']])('rejects the timeline position %j', (position) => {
    const { session } = record()
    expect(failure(getStateAt(session, position as number))).toMatchObject({ code: 'INVALID_POSITION', position: null })
  })
})

describe('historical inspection does not touch the live engine', () => {
  it('leaves the live state, log, counters and active tab unchanged', () => {
    const { engine, session } = record()
    const state = engine.state
    const log = engine.log
    const timeline = new ReplayTimeline(session, { checkpointInterval: 4 })
    timeline.verify()
    timeline.stateAt(5)
    getNavigationGraphAt(session, 9)
    expect(engine.state).toBe(state)
    expect(engine.log).toBe(log)
    expect(engine.log).toHaveLength(SCRIPT.length)
    expect(engine.dispatch({ type: 'BACK' }).seq).toBe(SCRIPT.length + 1)
  })

  it('returns deep-frozen results that callers cannot mutate', () => {
    const { session } = record()
    const result = replaySession(session)
    if (!result.ok) throw new Error('replay failed')
    expect(() => { result.state.counters.nextTabId = 1 }).toThrow(TypeError)
    const broken = failure(getStateAt(session, -1))
    expect(Object.isFrozen(broken)).toBe(true)
  })
})

describe('session-level failures', () => {
  it('rejects records that are not sessions', () => {
    for (const value of [null, 42, [], {}, { format: 'other', formatVersion: 1 }]) {
      expect(failure(replaySession(value))).toMatchObject({ code: 'INVALID_SESSION', position: null, lastVerifiedPosition: 0 })
    }
    const missingEvents = { ...editable(record([]).session), events: undefined }
    expect(failure(replaySession(missingEvents)).code).toBe('INVALID_SESSION')
  })

  it('rejects unsupported format and semantics versions', () => {
    const session = editable(record().session)
    expect(failure(replaySession({ ...session, formatVersion: 2 })).code).toBe('UNSUPPORTED_VERSION')
    expect(failure(replaySession({ ...session, semanticsVersion: 0 })).code).toBe('UNSUPPORTED_VERSION')
  })

  it('rejects an incomplete session whose event count does not match', () => {
    const session = editable(record().session)
    session.events.pop()
    expect(failure(replaySession(session)).code).toBe('INCOMPLETE_SESSION')
  })

  it('rejects a truncated session whose final event digest does not match', () => {
    const session = editable(record().session)
    session.events.pop()
    session.eventCount--
    expect(failure(replaySession(session))).toMatchObject({ code: 'INCOMPLETE_SESSION', lastVerifiedPosition: SCRIPT.length - 1 })
  })

  it('rejects an invalid initial state', () => {
    const session = editable(record().session)
    session.initialState.activeTabId = 'tab-99'
    expect(failure(replaySession(session)).code).toBe('INVALID_INITIAL_STATE')
  })

  it('rejects an initial state that does not match its recorded digest', () => {
    const session = editable(record().session)
    session.initialStateDigest = '0000000000000000'
    expect(failure(replaySession(session))).toMatchObject({ code: 'INITIAL_DIGEST_MISMATCH', expected: '0000000000000000' })
  })
})

describe('event-level failures', () => {
  function expectFailureAt(session: ReplaySession, position: number, code: string): ReplayFailure {
    const found = failure(replaySession(session))
    expect(found).toMatchObject({ code, position, lastVerifiedPosition: position - 1 })
    return found
  }

  it('detects a missing event', () => {
    const session = editable(record().session)
    session.events.splice(4, 1)
    session.eventCount--
    const found = expectFailureAt(session, 5, 'SEQUENCE_MISMATCH')
    expect(found).toMatchObject({ expected: 5, actual: 6 })
  })

  it('detects a duplicated event', () => {
    const session = editable(record().session)
    session.events.splice(5, 0, session.events[4]!)
    session.eventCount++
    expect(expectFailureAt(session, 6, 'SEQUENCE_MISMATCH')).toMatchObject({ expected: 6, actual: 5 })
  })

  it('detects reordered events', () => {
    const session = editable(record().session)
    ;[session.events[2], session.events[3]] = [session.events[3]!, session.events[2]!]
    expectFailureAt(session, 3, 'SEQUENCE_MISMATCH')
  })

  it('detects events renumbered after a deletion', () => {
    const session = editable(record().session)
    session.events.splice(4, 1)
    session.events.forEach((event, i) => { (event as { seq: number }).seq = i + 1 })
    session.eventCount--
    expectFailureAt(session, 5, 'STATE_DIGEST_BEFORE_MISMATCH')
  })

  it('detects a modified command payload', () => {
    const session = editable(record().session)
    ;(session.events[1] as { command: unknown }).command = { type: 'VISIT', url: C }
    expectFailureAt(session, 2, 'COMMAND_MODIFIED')
  })

  it('detects a modified command with a recomputed command digest through its effects', () => {
    const session = editable(record().session)
    ;(session.events[1] as { command: unknown }).command = { type: 'VISIT', url: C }
    resealCommand(session.events[1]!)
    const found = expectFailureAt(session, 2, 'STATE_DIGEST_AFTER_MISMATCH')
    expect(found.differences).toEqual(['stateDigestAfter'])
  })

  it('detects an equivalent-effect command change through the event digest chain', () => {
    const session = editable(record().session)
    ;(session.events[1] as { command: unknown }).command = { type: 'VISIT', url: `  ${B}` }
    resealCommand(session.events[1]!)
    expectFailureAt(session, 2, 'EVENT_DIGEST_MISMATCH')
  })

  it('detects a modified outcome and reports expected versus actual', () => {
    const session = editable(record().session)
    Object.assign(session.events[10]!, { outcome: 'applied', reason: null })
    const found = expectFailureAt(session, 11, 'OUTCOME_MISMATCH')
    expect(found.expected).toEqual({ outcome: 'applied', reason: null })
    expect(found.actual).toEqual({ outcome: 'noop', reason: 'FORWARD_STACK_EMPTY' })
  })

  it('detects modified tab identifiers', () => {
    const session = editable(record().session)
    Object.assign(session.events[12]!.tabs, { target: 'tab-7' })
    expectFailureAt(session, 13, 'TAB_MISMATCH')
  })

  it('detects a modified validation report', () => {
    const session = editable(record().session)
    Object.assign(session.events[0]!.validation, { candidate: 'not-evaluated' })
    expectFailureAt(session, 1, 'VALIDATION_MISMATCH')
  })

  it('detects before and after digest mismatches', () => {
    const before = editable(record().session)
    Object.assign(before.events[3]!, { stateDigestBefore: 'ffffffffffffffff' })
    expectFailureAt(before, 4, 'STATE_DIGEST_BEFORE_MISMATCH')
    const after = editable(record().session)
    Object.assign(after.events[3]!, { stateDigestAfter: 'ffffffffffffffff' })
    expectFailureAt(after, 4, 'STATE_DIGEST_AFTER_MISMATCH')
  })

  it('detects a tampered event digest', () => {
    const session = editable(record().session)
    Object.assign(session.events[6]!, { eventDigest: 'ffffffffffffffff' })
    expectFailureAt(session, 7, 'EVENT_DIGEST_MISMATCH')
  })

  it('rejects malformed event records', () => {
    const session = editable(record().session)
    Object.assign(session.events[2]!, { outcome: 'maybe' })
    expectFailureAt(session, 3, 'INVALID_EVENT')
  })

  it('rejects commands that are not in canonical logged form', () => {
    let deep: unknown = 'x'
    for (let i = 0; i < 20; i++) deep = { deep }
    const session = editable(record().session)
    ;(session.events[1] as { command: unknown }).command = { type: 'VISIT', url: B, deep }
    expectFailureAt(session, 2, 'UNSUPPORTED_COMMAND_REPRESENTATION')
    const live = { ...record().session, events: record().session.events.map((e, i) => (i === 1 ? { ...e, command: { type: 'BACK', f: () => 1 } } : e)) }
    expect(failure(replaySession(live))).toMatchObject({ code: 'UNSUPPORTED_COMMAND_REPRESENTATION', position: 2 })
  })

  it('verifies only the requested prefix', () => {
    const session = editable(record().session)
    Object.assign(session.events[10]!, { outcome: 'applied', reason: null })
    expect(getStateAt(session, 10).ok).toBe(true)
    expect(failure(getStateAt(session, 11)).position).toBe(11)
  })
})

describe('checkpoints', () => {
  it('records checkpoints at the configured interval during verified replay', () => {
    const { session } = record()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 5 })
    expect(timeline.checkpointPositions).toEqual([0])
    timeline.stateAt(17)
    expect(timeline.checkpointPositions).toEqual([0, 5, 10, 15])
  })

  it('starts from the nearest checkpoint at or before the requested position', () => {
    const { session } = record()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 5 })
    timeline.verify()
    timeline.stateAt(13)
    expect(timeline.lastReplay).toEqual({ startPosition: 10, eventsReplayed: 3 })
    timeline.stateAt(10)
    expect(timeline.lastReplay).toEqual({ startPosition: 10, eventsReplayed: 0 })
    timeline.stateAt(4)
    expect(timeline.lastReplay).toEqual({ startPosition: 0, eventsReplayed: 4 })
  })

  it('gives the same results as full replay at every position', () => {
    const { session, states } = record()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 3 })
    const positions = [...states.keys()].reverse() // query late positions first, then reuse checkpoints
    for (const position of positions) {
      const assisted = timeline.stateAt(position)
      const full = getStateAt(session, position)
      expect(assisted).toEqual(full)
      expect(assisted.ok && assisted.state).toEqual(states[position])
    }
  })

  it('respects the maximum number of checkpoints', () => {
    const { session } = record()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 2, maxCheckpoints: 4 })
    timeline.verify()
    expect(timeline.checkpointPositions).toEqual([0, 2, 4, 6])
  })

  it('never creates checkpoints at or beyond a failing event', () => {
    const session = editable(record().session)
    Object.assign(session.events[7]!, { outcome: 'noop' })
    const timeline = new ReplayTimeline(session, { checkpointInterval: 2 })
    expect(failure(timeline.verify()).position).toBe(8)
    expect(timeline.checkpointPositions).toEqual([0, 2, 4, 6])
    expect(failure(timeline.stateAt(9)).position).toBe(8)
  })

  it('is isolated from later changes to the source session object', () => {
    const session = editable(record().session)
    const timeline = new ReplayTimeline(session, { checkpointInterval: 2 })
    const before = timeline.stateAt(12)
    session.events[3]!.outcome = 'rejected'
    session.events.length = 2
    expect(timeline.stateAt(12)).toEqual(before)
    expect(timeline.verify().ok).toBe(true)
  })

  it('keeps checkpoints of different sessions separate', () => {
    const first = new ReplayTimeline(record().session, { checkpointInterval: 2 })
    const second = new ReplayTimeline(record(SCRIPT.slice(0, 6)).session, { checkpointInterval: 2 })
    first.verify()
    second.verify()
    expect(first.sessionId).not.toBe(second.sessionId)
    expect(second.checkpointPositions).toEqual([0, 2, 4, 6])
    expect(second.stateAt(6)).toEqual(getStateAt(record(SCRIPT.slice(0, 6)).session, 6))
  })

  it('rejects invalid checkpoint options', () => {
    const { session } = record([])
    expect(() => new ReplayTimeline(session, { checkpointInterval: 0 })).toThrow(RangeError)
    expect(() => new ReplayTimeline(session, { maxCheckpoints: -1 })).toThrow(RangeError)
  })

  it('reports session-level failures from every query', () => {
    const timeline = new ReplayTimeline({ format: 'nope' })
    expect(failure(timeline.stateAt(0)).code).toBe('INVALID_SESSION')
    expect(failure(timeline.graphAt(0)).code).toBe('INVALID_SESSION')
    expect(timeline.length).toBe(0)
  })
})
