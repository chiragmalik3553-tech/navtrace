import { describe, expect, it } from 'vitest'
import { NavigationEngine, cloneState } from '../engine/engine'
import {
  RecoveryError,
  acceptPartialRecovery,
  diagnoseSession,
  resumeRecovered,
  resumeSession,
} from '../engine/recovery'
import { captureSession, replaySession, verifySession, verifySessionPrefix } from '../engine/replay'
import type { BrowserState } from '../types/browser'
import type { RecoveryResult } from '../types/recovery'
import {
  RECOVERY_SCRIPT,
  STATE_FAULTS,
  type SessionFault,
  type StateFault,
  copySession,
  injectSessionFault,
  injectStateFault,
  recordScript,
} from './support/faults'

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

function catchError(run: () => unknown): RecoveryError {
  try {
    run()
  } catch (error) {
    if (error instanceof RecoveryError) return error
    throw error
  }
  throw new Error('expected a RecoveryError')
}

describe('healthy sessions', () => {
  it('reports HEALTHY for an intact session without a current-state snapshot', () => {
    const { session, engine } = recordScript()
    const result = diagnoseSession(session)
    expect(result.status).toBe('HEALTHY')
    expect(result.verifiedState).toEqual(engine.state)
    expect(result.verifiedPosition).toBe(RECOVERY_SCRIPT.length)
    expect(result.report).toMatchObject({
      status: 'HEALTHY',
      failure: null,
      historyPreserved: true,
      requiresApproval: false,
      options: ['RESUME_SESSION'],
      session: { eventsPresent: 20, verifiedEvents: 20, lastVerifiedPosition: 20, unverifiedEvents: 0, firstFailingPosition: null },
      currentState: { supplied: false, matchesVerifiedState: null },
    })
  })

  it('reports HEALTHY when the supplied snapshot equals the verified state, even as an unfrozen JSON copy', () => {
    const { session, engine } = recordScript()
    const snapshot = JSON.parse(JSON.stringify(engine.state)) as BrowserState
    const result = diagnoseSession(session, { currentState: snapshot })
    expect(result.status).toBe('HEALTHY')
    expect(result.report.currentState).toMatchObject({ supplied: true, matchesVerifiedState: true, differences: [], structuralViolations: [] })
  })
})

describe('complete recovery of a damaged current state', () => {
  const expectedKind: Record<StateFault, string | null> = {
    BROKEN_TAB_LINK: 'TAB_LINKS',
    MISSING_ACTIVE_TAB: 'ACTIVE_TAB',
    MISSING_ENTRY: 'ENTRIES',
    INVALID_COUNTER: 'COUNTERS',
    ANCESTRY_CYCLE: 'NAVIGATION_CYCLE',
    HISTORY_STACK: 'HISTORY',
    BRANCH_REFERENCE: 'BRANCHES',
    VALID_BUT_WRONG: null,
  }

  it.each(STATE_FAULTS)('recovers the verified state from a %s snapshot', (fault) => {
    const { session, engine } = recordScript()
    const damaged = injectStateFault(engine.state, fault)
    const result = diagnoseSession(session, { currentState: damaged })
    expect(result.status).toBe('FULLY_RECOVERED')
    expect(result.verifiedState).toEqual(engine.state)
    expect(result.report.failure?.scope).toBe('CURRENT_STATE')
    expect(result.report.historyPreserved).toBe(true)
    expect(result.report.requiresApproval).toBe(false)
    expect(result.report.currentState.matchesVerifiedState).toBe(false)
    const kind = expectedKind[fault]
    if (kind === null) {
      expect(result.report.failure?.code).toBe('DIVERGED_FROM_HISTORY')
      expect(result.report.currentState.structuralViolations).toEqual([])
      expect(result.report.currentState.differences.length).toBeGreaterThan(0)
    } else {
      expect(result.report.failure?.code).toBe('STRUCTURALLY_INVALID')
      expect(result.report.currentState.corruptionKinds).toContain(kind)
    }
  })

  it('reports exactly which parts of a valid-looking state disagree with history', () => {
    const { session, engine } = recordScript()
    const wrong = injectStateFault(engine.state, 'VALID_BUT_WRONG')
    const { differences } = diagnoseSession(session, { currentState: wrong }).report.currentState
    expect(differences).toEqual(expect.arrayContaining(['counters', 'tabs.tab-2']))
    expect(differences.some((d) => d.startsWith('entries.'))).toBe(true)
  })

  it('handles a snapshot that is not a state at all', () => {
    const { session } = recordScript()
    for (const snapshot of [null, 42, {}, { tabs: 'x' }]) {
      const result = diagnoseSession(session, { currentState: snapshot })
      expect(result.status).toBe('FULLY_RECOVERED')
      expect(result.report.currentState.corruptionKinds).toContain('STRUCTURE')
    }
  })

  it('recovers sessions that started from a custom initial state', () => {
    const custom = recordScript(RECOVERY_SCRIPT.slice(0, 12)).engine.state
    const { session, engine } = recordScript(RECOVERY_SCRIPT.slice(12), custom)
    const result = diagnoseSession(session, { currentState: injectStateFault(engine.state, 'MISSING_ENTRY') })
    expect(result.status).toBe('FULLY_RECOVERED')
    expect(result.verifiedState).toEqual(engine.state)
  })
})

describe('resuming a verified session', () => {
  it('rebuilds an engine that keeps the original initial state, events, chain and counters', () => {
    const { session, engine } = recordScript()
    const resumed = resumeRecovered(diagnoseSession(session, { currentState: injectStateFault(engine.state, 'BROKEN_TAB_LINK') }))
    expect(resumed.initialState).toEqual(engine.initialState)
    expect(resumed.initialStateDigest).toBe(engine.initialStateDigest)
    expect(resumed.log).toEqual(engine.log)
    expect(resumed.state).toEqual(engine.state)
    expect(resumed.state.counters).toEqual(engine.state.counters)
    expect(captureSession(resumed)).toEqual(session)
  })

  it('continues the event sequence and chain, and stays replayable', () => {
    const { session, engine } = recordScript()
    const resumed = resumeRecovered(diagnoseSession(session))
    for (const command of [{ type: 'VISIT', url: 'https://after.test/' }, { type: 'BACK' }, { type: 'OPEN_TAB' }]) {
      const live = engine.dispatch(command)
      const continued = resumed.dispatch(command)
      expect(continued.seq).toBe(live.seq)
      expect(continued).toEqual(live)
    }
    expect(resumed.log.at(-1)!.seq).toBe(RECOVERY_SCRIPT.length + 3)
    expect(verifySession(captureSession(resumed))).toMatchObject({ ok: true, position: RECOVERY_SCRIPT.length + 3 })
  })

  it('resumeSession verifies and resumes in one call, and refuses sessions that are not fully verified', () => {
    const { session } = recordScript()
    const ok = resumeSession(session)
    expect(ok.ok && ok.engine.log.length).toBe(RECOVERY_SCRIPT.length)
    const broken = resumeSession(injectSessionFault(session, 'OUTCOME', 3).session)
    expect(broken.ok).toBe(false)
    expect(broken.recovery.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
  })

  it('refuses results it did not produce, including copies of genuine results', () => {
    const genuine = diagnoseSession(recordScript().session)
    const forged = JSON.parse(JSON.stringify(genuine)) as RecoveryResult
    expect(catchError(() => resumeRecovered(forged)).code).toBe('NOT_A_RECOVERY_RESULT')
    expect(catchError(() => resumeRecovered({ ...genuine })).code).toBe('NOT_A_RECOVERY_RESULT')
    expect(catchError(() => resumeRecovered({ status: 'HEALTHY' } as unknown as RecoveryResult)).code).toBe('NOT_A_RECOVERY_RESULT')
  })

  it('refuses to resume partial and unrecoverable results directly', () => {
    const { session } = recordScript()
    const partial = diagnoseSession(injectSessionFault(session, 'OUTCOME', 5).session)
    expect(catchError(() => resumeRecovered(partial)).code).toBe('APPROVAL_REQUIRED')
    const dead = diagnoseSession(injectSessionFault(session, 'VERSION', 0).session)
    expect(catchError(() => resumeRecovered(dead)).code).toBe('UNRECOVERABLE')
  })
})

describe('partial recovery of corrupted event logs', () => {
  it.each<[SessionFault, number]>([
    ['OUTCOME', 0], ['OUTCOME', 9], ['OUTCOME', 19],
    ['STATE_DIGEST_AFTER', 10], ['COMMAND', 4],
    ['MISSING_EVENT', 0], ['MISSING_EVENT', 8],
    ['DUPLICATE_EVENT', 6], ['REORDERED_EVENTS', 12],
  ])('offers the verified prefix for %s at event index %i', (fault, index) => {
    const { session, states } = recordScript()
    const { session: damaged, expect: expectation } = injectSessionFault(session, fault, index)
    if (expectation.scope !== 'EVENT') throw new Error('fixture expectation')
    const k = expectation.verified
    const result = diagnoseSession(damaged)
    expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
    expect(result.verifiedPosition).toBe(k)
    expect(result.verifiedState).toEqual(states[k])
    expect(result.unverifiedEvents).toHaveLength(damaged.events.length - k)
    expect(result.report).toMatchObject({
      failure: { scope: 'EVENT', position: k + 1 },
      historyPreserved: false,
      requiresApproval: true,
      options: ['ACCEPT_VERIFIED_PREFIX'],
      session: { verifiedEvents: k, lastVerifiedPosition: k, firstFailingPosition: k + 1, unverifiedEvents: damaged.events.length - k },
    })
  })

  it('distinguishes envelope-only inconsistencies from event failures', () => {
    const { session } = recordScript()
    for (const fault of ['EVENT_COUNT', 'FINAL_DIGEST', 'TRUNCATED', 'MISSING_EVENT'] as const) {
      const index = fault === 'TRUNCATED' ? 15 : RECOVERY_SCRIPT.length - 1
      const { session: damaged, expect: expectation } = injectSessionFault(session, fault, index)
      if (expectation.scope !== 'ENVELOPE') throw new Error('fixture expectation')
      const result = diagnoseSession(damaged)
      expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
      expect(result.report.failure).toMatchObject({ scope: 'ENVELOPE', code: 'INCOMPLETE_SESSION', position: null })
      expect(result.report.session.replayFailure).toBeNull()
      expect(result.verifiedPosition).toBe(expectation.verified)
      expect(result.unverifiedEvents).toEqual([])
      expect(result.report.limitations.join(' ')).toMatch(/missing from the end/)
    }
  })

  it('keeps strict replay strict while prefix verification reads past envelope metadata', () => {
    const { session } = recordScript()
    const { session: damaged } = injectSessionFault(session, 'EVENT_COUNT', 0)
    expect(replaySession(damaged)).toMatchObject({ ok: false, failure: { code: 'INCOMPLETE_SESSION' } })
    const prefix = verifySessionPrefix(damaged)
    expect(prefix.ok && prefix.prefix.verifiedPosition).toBe(RECOVERY_SCRIPT.length)
    expect(prefix.ok && prefix.prefix.footerFailure?.code).toBe('INCOMPLETE_SESSION')
  })

  it('requires explicit approval that restates the reviewed position', () => {
    const { session } = recordScript()
    const partial = diagnoseSession(injectSessionFault(session, 'OUTCOME', 9).session)
    expect(catchError(() => acceptPartialRecovery(partial, undefined as never)).code).toBe('APPROVAL_REQUIRED')
    expect(catchError(() => acceptPartialRecovery(partial, { acceptHistoryLoss: false as never, verifiedPosition: 9 })).code).toBe('APPROVAL_REQUIRED')
    expect(catchError(() => acceptPartialRecovery(partial, { acceptHistoryLoss: true, verifiedPosition: 8 })).code).toBe('APPROVAL_MISMATCH')
    expect(catchError(() => acceptPartialRecovery(diagnoseSession(session), { acceptHistoryLoss: true, verifiedPosition: 20 })).code).toBe('NOT_PARTIAL')
  })

  it('builds a continuation from the verified prefix only after approval, keeping the suffix', () => {
    const { session, engine, states } = recordScript()
    const damaged = injectSessionFault(session, 'OUTCOME', 9).session
    const untouched = JSON.stringify(damaged)
    const partial = diagnoseSession(damaged)
    const accepted = acceptPartialRecovery(partial, { acceptHistoryLoss: true, verifiedPosition: 9 })

    expect(accepted.engine.log).toEqual(engine.log.slice(0, 9))
    expect(accepted.engine.state).toEqual(states[9])
    expect(accepted.engine.dispatch({ type: 'BACK' }).seq).toBe(10)
    expect(verifySession(captureSession(accepted.engine)).ok).toBe(true)
    expect(accepted.unverifiedEvents.map((u) => u.record)).toEqual(damaged.events.slice(9))
    expect(accepted.report.decisions.join(' ')).toMatch(/approved/)
    // The damaged record itself is untouched and still owned by the caller.
    expect(JSON.stringify(damaged)).toBe(untouched)
    expect(Object.isFrozen(damaged)).toBe(false)
  })

  it('can accept a verified prefix of zero events (corruption at the first event)', () => {
    const { session, engine } = recordScript()
    const partial = diagnoseSession(injectSessionFault(session, 'OUTCOME', 0).session)
    const accepted = acceptPartialRecovery(partial, { acceptHistoryLoss: true, verifiedPosition: 0 })
    expect(accepted.engine.log).toEqual([])
    expect(accepted.engine.state).toEqual(engine.initialState)
  })
})

describe('unrecoverable sessions', () => {
  it.each<[SessionFault, string, string]>([
    ['INITIAL_STATE', 'INITIAL_STATE', 'INVALID_INITIAL_STATE'],
    ['INITIAL_DIGEST', 'INITIAL_STATE', 'INITIAL_DIGEST_MISMATCH'],
    ['VERSION', 'SESSION_FORMAT', 'UNSUPPORTED_VERSION'],
    ['NOT_A_SESSION', 'SESSION_FORMAT', 'INVALID_SESSION'],
  ])('fails safely for %s', (fault, scope, code) => {
    const { session, engine } = recordScript()
    const result = diagnoseSession(injectSessionFault(session, fault, 0).session, { currentState: engine.state })
    expect(result.status).toBe('UNRECOVERABLE')
    expect(result.verifiedState).toBeNull()
    expect(result.report).toMatchObject({ failure: { scope, code }, options: [], historyPreserved: false, requiresApproval: false })
    expect(result.report.currentState.supplied).toBe(true)
  })

  it('treats non-session input as unrecoverable', () => {
    for (const input of [undefined, null, 'session', []]) expect(diagnoseSession(input).status).toBe('UNRECOVERABLE')
  })
})

describe('recovery results', () => {
  it('are deep-frozen, detached from the caller snapshot and JSON-serializable reports', () => {
    const { session, engine } = recordScript()
    const snapshot = injectStateFault(engine.state, 'MISSING_ENTRY')
    const result = diagnoseSession(session, { currentState: snapshot })
    expect(isDeepFrozen(result)).toBe(true)
    expect(result.verifiedState).not.toBe(snapshot)
    expect(Object.isFrozen(snapshot)).toBe(false)
    expect(JSON.parse(JSON.stringify(result.report))).toEqual(result.report)
  })

  it('are deterministic across repeated attempts and JSON round trips', () => {
    const { session, engine } = recordScript()
    const damaged = injectSessionFault(session, 'DUPLICATE_EVENT', 6).session
    const first = diagnoseSession(damaged, { currentState: engine.state })
    const second = diagnoseSession(copySession(damaged), { currentState: cloneState(engine.state) })
    expect(second.report).toEqual(first.report)
    expect(second.verifiedState).toEqual(first.verifiedState)
  })

  it('reports a resumed engine as healthy on the next diagnosis', () => {
    const { session } = recordScript()
    const resumed = resumeRecovered(diagnoseSession(session))
    resumed.dispatch({ type: 'VISIT', url: 'https://after.test/' })
    expect(diagnoseSession(captureSession(resumed), { currentState: resumed.state }).status).toBe('HEALTHY')
  })

  it('never touches the live engine', () => {
    const { session, engine } = recordScript()
    const state = engine.state
    const log = engine.log
    diagnoseSession(session, { currentState: injectStateFault(engine.state, 'BROKEN_TAB_LINK') })
    resumeRecovered(diagnoseSession(session))
    expect(engine.state).toBe(state)
    expect(engine.log).toBe(log)
    expect(new NavigationEngine(engine.state).state).toEqual(state)
  })
})
