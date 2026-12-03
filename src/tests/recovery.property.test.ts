import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { acceptPartialRecovery, diagnoseSession, resumeRecovered } from '../engine/recovery'
import { captureSession, verifySession } from '../engine/replay'
import type { BrowserState } from '../types/browser'
import { STATE_FAULTS, type SessionFault, injectSessionFault, injectStateFault } from './support/faults'
import { drive, navigationCommand } from './support/generators'

/** Faults that leave a verifiable prefix (event-level or footer-level). */
const PREFIX_FAULTS: SessionFault[] = [
  'OUTCOME', 'STATE_DIGEST_AFTER', 'COMMAND', 'MISSING_EVENT', 'DUPLICATE_EVENT',
  'REORDERED_EVENTS', 'TRUNCATED', 'EVENT_COUNT', 'FINAL_DIGEST',
]
const FATAL_FAULTS: SessionFault[] = ['INITIAL_STATE', 'INITIAL_DIGEST', 'VERSION', 'NOT_A_SESSION']

const sessionCommands = (minLength: number) => fc.array(navigationCommand, { size: 'max', minLength, maxLength: 100 })
const laterCommands = fc.array(navigationCommand, { size: 'max', maxLength: 40 })

describe('complete recovery of a corrupted current state', () => {
  it('recovers the exact state, and the resumed engine behaves like an uninterrupted reference engine', () => {
    fc.assert(
      fc.property(sessionCommands(0), fc.constantFrom(...STATE_FAULTS), laterCommands, (before, fault, after) => {
        // Reference engine: runs `before`, then (later) `after`, without interruption.
        const reference = drive(before, false)
        const session = captureSession(reference.engine)
        const expectedState: BrowserState = reference.engine.state
        const damaged = injectStateFault(expectedState, fault)

        const result = diagnoseSession(session, { currentState: damaged })
        expect(result.status).toBe('FULLY_RECOVERED')
        expect(result.verifiedState).toEqual(expectedState)
        expect(result.report.historyPreserved).toBe(true)

        const resumed = resumeRecovered(result)
        expect(resumed.log).toEqual(reference.engine.log)
        drive(after, false, reference.engine, reference.model)
        for (const event of reference.engine.log.slice(session.eventCount)) resumed.dispatch(event.command)
        expect(resumed.log).toEqual(reference.engine.log)
        expect(resumed.state).toEqual(reference.engine.state)
        expect(verifySession(captureSession(resumed)).ok).toBe(true)
      }),
      { numRuns: 100 },
    )
  }, 60_000)
})

describe('partial recovery of a corrupted event log', () => {
  it('offers exactly the verifiable prefix, and the accepted continuation matches it', () => {
    fc.assert(
      fc.property(sessionCommands(1), fc.constantFrom(...PREFIX_FAULTS), fc.nat(), (commands, fault, pick) => {
        const { engine, states } = drive(commands, false)
        const expected = [engine.initialState, ...states]
        const session = captureSession(engine)
        const { session: damaged, expect: expectation } = injectSessionFault(session, fault, pick % session.events.length)
        if (expectation.scope === 'UNRECOVERABLE') throw new Error('prefix fault expected')
        const k = expectation.verified

        const result = diagnoseSession(damaged)
        expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
        expect(result.report.failure?.scope).toBe(expectation.scope)
        expect(result.verifiedPosition).toBe(k)
        expect(result.verifiedState).toEqual(expected[k])
        expect(result.unverifiedEvents).toHaveLength(damaged.events.length - k)
        expect(result.report.requiresApproval).toBe(true)

        const accepted = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: k })
        expect(accepted.engine.log).toEqual(engine.log.slice(0, k))
        expect(accepted.engine.state).toEqual(expected[k])
        expect(accepted.engine.dispatch({ type: 'VISIT', url: 'https://continued.test/' }).seq).toBe(k + 1)
        expect(verifySession(captureSession(accepted.engine)).ok).toBe(true)
      }),
      { numRuns: 200 },
    )
  }, 60_000)

  it('fails safely when the envelope, version or initial state cannot be verified', () => {
    fc.assert(
      fc.property(sessionCommands(1), fc.constantFrom(...FATAL_FAULTS), (commands, fault) => {
        const { session } = (() => {
          const { engine } = drive(commands, false)
          return { session: captureSession(engine) }
        })()
        const result = diagnoseSession(injectSessionFault(session, fault, 0).session)
        expect(result.status).toBe('UNRECOVERABLE')
        expect(result.verifiedState).toBeNull()
        expect(result.report.options).toEqual([])
      }),
      { numRuns: 100 },
    )
  })
})

describe('generator sizing', () => {
  it('produces realistic session lengths and covers every fault kind', () => {
    const lengths = fc.sample(sessionCommands(1), { numRuns: 300, seed: 11 }).map((c) => c.length).sort((a, b) => a - b)
    expect(lengths[150]).toBeGreaterThanOrEqual(30) // median
    expect(lengths[299]).toBeGreaterThanOrEqual(90)
    const faults = fc.sample(fc.constantFrom(...PREFIX_FAULTS), { numRuns: 300, seed: 11 })
    for (const fault of PREFIX_FAULTS) expect(faults).toContain(fault)
  })
})
