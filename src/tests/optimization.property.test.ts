/**
 * Randomized equivalence of the Phase 7B optimized paths with the
 * conservative paths they replace. The conservative path is still in the
 * engine: an untrusted state (a cloneState copy) gets full pre-validation,
 * a full copy as candidate and the generic digest, exactly as before.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { NavigationEngine, applyCommand, cloneState, engineStateDigest, isTrustedState } from '../engine/engine'
import { acceptPartialRecovery, diagnoseSession, resumeSession } from '../engine/recovery'
import { captureSession, engineTimeline, getStateAt } from '../engine/replay'
import type { BrowserState } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import { type GeneratedCommand, drive, navigationCommand, resolve, tabChurnCommand } from './support/generators'
import { initialModel, modelStep } from './support/referenceModel'

const longSessions = fc.array(fc.oneof(navigationCommand, tabChurnCommand), { size: 'max', minLength: 1, maxLength: 250 })

describe('optimized and conservative paths are equivalent', () => {
  it('gives identical outcomes, reports, states and digests at every step of long random sessions', () => {
    fc.assert(
      fc.property(longSessions, (commands: GeneratedCommand[]) => {
        let trusted: BrowserState = new NavigationEngine().state
        const model = initialModel()
        for (const generated of commands) {
          const command = resolve(generated, model)
          modelStep(model, command)
          const optimized = applyCommand(trusted, command)
          const conservative = applyCommand(cloneState(trusted), command)
          expect(isTrustedState(trusted)).toBe(true)
          expect({ ...optimized, state: null }).toEqual({ ...conservative, state: null })
          expect(optimized.state).toEqual(conservative.state)
          expect(engineStateDigest(optimized.state)).toBe(stateDigest(conservative.state))
          trusted = optimized.state
        }
      }),
      { numRuns: 60 },
    )
  })

  it('computes the generic digest for every trusted state', () => {
    fc.assert(
      fc.property(longSessions, (commands) => {
        const { states } = drive(commands, false)
        for (const state of states) expect(engineStateDigest(state)).toBe(stateDigest(state))
      }),
      { numRuns: 60 },
    )
  })

  it('keeps every earlier state of a long session unchanged and frozen', () => {
    fc.assert(
      fc.property(longSessions, (commands) => {
        const engine = new NavigationEngine()
        const held: [BrowserState, string][] = []
        const model = initialModel()
        for (const generated of commands) {
          const command = resolve(generated, model)
          modelStep(model, command)
          engine.dispatch(command)
          held.push([engine.state, JSON.stringify(engine.state)])
        }
        for (const [state, json] of held) {
          expect(JSON.stringify(state)).toBe(json)
          expect(Object.isFrozen(state.entries.buckets)).toBe(true)
        }
      }),
      { numRuns: 40 },
    )
  })
})

describe('single-pass recovery matches a rebuild through the public API', () => {
  function rebuild(initial: BrowserState, events: readonly NavigationEvent[]): NavigationEngine {
    const engine = new NavigationEngine(initial)
    for (const event of events) engine.dispatch(event.command)
    return engine
  }

  it('resumes healthy sessions and accepts verified prefixes identically to a rebuild', () => {
    fc.assert(
      fc.property(longSessions, fc.nat(), (commands, pick) => {
        const { engine } = drive(commands, false)
        const session = captureSession(engine)
        const resumed = resumeSession(session)
        expect(resumed.ok).toBe(true)
        if (!resumed.ok) return
        expect(JSON.stringify(captureSession(resumed.engine))).toBe(JSON.stringify(session))

        const at = pick % session.eventCount
        const damaged = JSON.parse(JSON.stringify(session)) as { events: { seq: number }[] }
        damaged.events[at]!.seq += 1
        const result = diagnoseSession(damaged)
        expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
        expect(result.verifiedPosition).toBe(at)
        const accepted = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: at }).engine
        const reference = rebuild(engine.initialState, engine.log.slice(0, at))
        expect(captureSession(accepted)).toEqual(captureSession(reference))
        expect(accepted.dispatch({ type: 'BACK' })).toEqual(reference.dispatch({ type: 'BACK' }))
      }),
      { numRuns: 40 },
    )
  })
})

describe('incremental engine timelines', () => {
  it('answer every query like an independent one-shot replay while the engine keeps running', () => {
    fc.assert(
      fc.property(fc.array(longSessions, { size: 'max', minLength: 1, maxLength: 4 }), fc.array(fc.nat(), { size: 'max', maxLength: 8 }), (chunks, picks) => {
        const engine = new NavigationEngine()
        const model = initialModel()
        for (const chunk of chunks) {
          for (const generated of chunk) {
            const command = resolve(generated, model)
            modelStep(model, command)
            engine.dispatch(command)
          }
          const timeline = engineTimeline(engine)
          const verified = timeline.verify()
          expect(verified.ok && verified.state).toEqual(engine.state)
          const session = captureSession(engine)
          for (const pick of picks) {
            const position = pick % (session.eventCount + 1)
            expect(timeline.stateAt(position)).toEqual(getStateAt(session, position))
          }
        }
      }),
      { numRuns: 25 },
    )
  })
})
