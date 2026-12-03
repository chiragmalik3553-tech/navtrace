import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { NavigationEngine } from '../engine/engine'
import { ReplayTimeline, captureSession, getStateAt } from '../engine/replay'
import type { BrowserState } from '../types/browser'
import type { NavigationEvent } from '../types/events'
import type { ReplaySession } from '../types/replay'
import { type GeneratedCommand, drive, navigationCommand, project } from './support/generators'

/**
 * Records a session independently of replay: the live engine's state after
 * every command is kept as the expected historical state. Optionally starts
 * from a custom initial state produced by a prefix of commands.
 */
function recordSession(prefix: GeneratedCommand[], commands: GeneratedCommand[]) {
  const start = prefix.length > 0 ? drive(prefix, false).engine.state : undefined
  const engine = new NavigationEngine(start)
  const { states } = drive(commands, true, engine, project(engine.state))
  return { engine, expected: [engine.initialState, ...states], session: captureSession(engine) }
}

describe('replay reconstructs independently recorded history', () => {
  it('matches the live state at every queried position, with and without checkpoints, after a JSON round trip', () => {
    fc.assert(
      fc.property(
        fc.array(navigationCommand, { size: 'max', maxLength: 30 }),
        fc.array(navigationCommand, { size: 'max', maxLength: 120 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 10 }),
        fc.array(fc.nat(), { size: 'max', maxLength: 15 }),
        (prefix, commands, interval, maxCheckpoints, picks) => {
          const { engine, expected, session } = recordSession(prefix, commands)
          const json = JSON.parse(JSON.stringify(session)) as unknown
          const timeline = new ReplayTimeline(json, { checkpointInterval: interval, maxCheckpoints })

          const full = timeline.verify()
          expect(full.ok).toBe(true)
          expect(full.ok && full.state).toEqual(engine.state)

          for (const position of [0, ...picks.map((p) => p % (commands.length + 1)), commands.length]) {
            const assisted = timeline.stateAt(position)
            if (!assisted.ok) throw new Error(`position ${position}: ${assisted.failure.code}`)
            expect(assisted.state).toEqual(expected[position])
            expect(assisted.stateDigest).toBe(stateDigest(expected[position]!))
            expect(assisted).toEqual(getStateAt(json, position))
          }
          expect(timeline.checkpointPositions.length).toBeLessThanOrEqual(maxCheckpoints)
        },
      ),
      { numRuns: 100 },
    )
  }, 60_000)
})

type Tamper = 'seq' | 'delete' | 'duplicate' | 'swap' | 'command' | 'outcome' | 'tabs' | 'validation' | 'digestBefore' | 'digestAfter' | 'eventDigest'

const TAMPERS: Tamper[] = ['seq', 'delete', 'duplicate', 'swap', 'command', 'outcome', 'tabs', 'validation', 'digestBefore', 'digestAfter', 'eventDigest']

/**
 * Applies one modification at event `index` of a mutable session copy and
 * returns the position verification must fail at (null for a session-level
 * failure).
 */
function tamper(session: ReplaySession, kind: Tamper, index: number): number | null {
  const events = session.events as (NavigationEvent & Record<string, unknown>)[]
  const event = events[index]!
  const flip = (value: string, options: string[]) => options.find((o) => o !== value)!
  switch (kind) {
    case 'seq':
      event.seq += 1
      return index + 1
    case 'delete':
      events.splice(index, 1)
      session.eventCount--
      return index === events.length ? null : index + 1 // removing the last event is caught by the footer
    case 'duplicate':
      events.splice(index, 0, structuredClone(event))
      session.eventCount++
      return index + 2
    case 'swap':
      if (index + 1 >= events.length) return tamper(session, 'seq', index)
      ;[events[index], events[index + 1]] = [events[index + 1]!, event]
      return index + 1
    case 'command':
      event.command = canonicalEquals(event.command, { type: 'BACK' }) ? { type: 'FORWARD' } : { type: 'BACK' }
      return index + 1
    case 'outcome':
      event.outcome = flip(event.outcome, ['applied', 'noop', 'rejected']) as NavigationEvent['outcome']
      return index + 1
    case 'tabs':
      event.tabs = { ...event.tabs, target: event.tabs.target === 'tab-99' ? 'tab-98' : 'tab-99' }
      return index + 1
    case 'validation':
      event.validation = { ...event.validation, preState: event.validation.preState === 'valid' ? 'invalid' : 'valid' }
      return index + 1
    case 'digestBefore':
      event.stateDigestBefore = flip(event.stateDigestBefore, ['0000000000000000', '1111111111111111'])
      return index + 1
    case 'digestAfter':
      event.stateDigestAfter = flip(event.stateDigestAfter, ['0000000000000000', '1111111111111111'])
      return index + 1
    case 'eventDigest':
      event.eventDigest = flip(event.eventDigest, ['0000000000000000', '1111111111111111'])
      return index + 1
  }
}

function canonicalEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

describe('replay detects every single modification of a recorded session', () => {
  it('fails at exactly the modified event and reports the last verified position', () => {
    fc.assert(
      fc.property(
        fc.array(navigationCommand, { size: 'max', minLength: 1, maxLength: 60 }),
        fc.constantFrom(...TAMPERS),
        fc.nat(),
        (commands, kind, pick) => {
          const { session } = recordSession([], commands)
          const copy = JSON.parse(JSON.stringify(session)) as ReplaySession
          const index = pick % copy.events.length
          const failAt = tamper(copy, kind, index)

          const result = new ReplayTimeline(copy, { checkpointInterval: 3 }).verify()
          expect(result.ok).toBe(false)
          if (result.ok) return
          if (failAt === null) {
            expect(result.failure).toMatchObject({ code: 'INCOMPLETE_SESSION', position: null })
          } else {
            expect(result.failure.position).toBe(failAt)
            expect(result.failure.lastVerifiedPosition).toBe(failAt - 1)
          }
        },
      ),
      { numRuns: 300 },
    )
  })

  it('verifies every unmodified prefix before the modification', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { size: 'max', minLength: 2, maxLength: 40 }), fc.nat(), (commands, pick) => {
        const { session, expected } = recordSession([], commands)
        const copy = JSON.parse(JSON.stringify(session)) as ReplaySession
        const index = pick % copy.events.length
        tamper(copy, 'outcome', index)
        const timeline = new ReplayTimeline(copy, { checkpointInterval: 2 })
        for (let position = 0; position <= index; position++) {
          const result = timeline.stateAt(position)
          expect(result.ok && (result.state as BrowserState)).toEqual(expected[position])
        }
        expect(timeline.stateAt(index + 1).ok).toBe(false)
      }),
      { numRuns: 100 },
    )
  })
})
