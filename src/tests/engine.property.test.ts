import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { InvalidStateError, NavigationEngine, applyCommand, cloneState } from '../engine/engine'
import { hashMapDelete, hashMapGet } from '../engine/hashMap'
import { validateState } from '../engine/validator'
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { EntryId, NavigationEntry } from '../types/history'
import {
  INVALID_URLS,
  MALFORMED_TAB_IDS,
  type Model,
  PADDED_URLS,
  VALID_URLS,
  WELL_FORMED_TAB_IDS,
  initialModel,
  modelStep,
} from './support/referenceModel'
import { tabOrder } from './support/view'

type RawCommand = Record<string, unknown> | null

const urlInput = fc.oneof(
  { arbitrary: fc.constantFrom(...VALID_URLS), weight: 8 },
  { arbitrary: fc.constantFrom(...PADDED_URLS), weight: 1 },
  { arbitrary: fc.constantFrom(...INVALID_URLS), weight: 1 },
)

function tabIdInput(maxTab: number): fc.Arbitrary<unknown> {
  return fc.oneof(
    { arbitrary: fc.constantFrom(...WELL_FORMED_TAB_IDS.slice(0, maxTab)), weight: 8 },
    { arbitrary: fc.constantFrom(...MALFORMED_TAB_IDS), weight: 1 },
  )
}

interface Weights {
  visit: number
  back: number
  forward: number
  open: number
  close: number
  switchTab: number
  cycle: number
  bogus: number
}

function commandArb(w: Weights, maxTab: number): fc.Arbitrary<RawCommand> {
  const tabId = tabIdInput(maxTab)
  return fc.oneof(
    { arbitrary: urlInput.map((url) => ({ type: 'VISIT', url })), weight: w.visit },
    { arbitrary: fc.constant({ type: 'BACK' }), weight: w.back },
    { arbitrary: fc.constant({ type: 'FORWARD' }), weight: w.forward },
    { arbitrary: fc.option(urlInput, { nil: undefined }).map((url) => (url === undefined ? { type: 'OPEN_TAB' } : { type: 'OPEN_TAB', url })), weight: w.open },
    { arbitrary: fc.option(tabId, { nil: undefined }).map((id) => (id === undefined ? { type: 'CLOSE_TAB' } : { type: 'CLOSE_TAB', tabId: id })), weight: w.close },
    { arbitrary: tabId.map((id) => ({ type: 'SWITCH_TAB', tabId: id })), weight: w.switchTab },
    { arbitrary: fc.constantFrom({ type: 'NEXT_TAB' }, { type: 'PREVIOUS_TAB' }), weight: w.cycle },
    { arbitrary: fc.constantFrom({ type: 'RELOAD' }, { type: 'visit', url: VALID_URLS[0] }, null), weight: w.bogus },
  )
}

/** History-heavy mix. */
const navigationCommand = commandArb({ visit: 6, back: 4, forward: 3, open: 2, close: 2, switchTab: 2, cycle: 4, bogus: 1 }, 8)
/** Tab-heavy mix: many tabs opened and closed in random orders. */
const tabChurnCommand = commandArb({ visit: 2, back: 1, forward: 1, open: 5, close: 5, switchTab: 3, cycle: 3, bogus: 0 }, 40)

/**
 * Projects engine state into the model's shape. Reads hash-map buckets
 * directly so that the projection does not depend on the engine's lookups.
 */
function project(state: BrowserState): Model {
  const tabs = new Map<string, TabNode>(state.tabs.buckets.flat().map((e) => [e.key, e.value]))
  const entries = new Map<string, NavigationEntry>(state.entries.buckets.flat().map((e) => [e.key, e.value]))
  const entry = (id: EntryId) => ({ id, url: entries.get(id)!.url })
  const order = tabOrder(state)
  return {
    tabs: order.map((id) => {
      const { back, current, forward } = tabs.get(id)!.history
      return { id, history: [...back, current, ...[...forward].reverse()].map(entry), index: back.length }
    }),
    active: order.indexOf(state.activeTabId),
    archive: state.archive.map((b) => ({
      id: b.id,
      tabId: b.tabId,
      fork: b.forkEntryId,
      replacedBy: b.replacedByEntryId,
      entries: b.entryIds.map(entry),
    })),
    parents: Object.fromEntries([...entries.values()].map((e) => [e.id, e.parentId])),
    next: { tab: state.counters.nextTabId, entry: state.counters.nextEntryId, branch: state.counters.nextBranchId },
  }
}

function runAgainstModel(commands: RawCommand[]): void {
  const engine = new NavigationEngine()
  const model = initialModel()
  commands.forEach((command, i) => {
    const before = engine.state
    const event = engine.dispatch(command)
    const expected = modelStep(model, command)

    expect({ outcome: event.outcome, reason: event.reason }).toEqual(expected)
    expect(event.seq).toBe(i + 1)
    if (event.outcome === 'applied') expect(validateState(engine.state)).toEqual([])
    else expect(engine.state).toBe(before)
    expect(project(engine.state)).toEqual(model)
  })
  expect(engine.log).toHaveLength(commands.length)
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

describe('engine vs. independent reference model', () => {
  it('agrees on outcomes, histories, archive, parents and identifiers after every command', () => {
    fc.assert(fc.property(fc.array(navigationCommand, { maxLength: 200 }), runAgainstModel), { numRuns: 300 })
  })

  it('agrees under heavy random opening, closing and switching of tabs', () => {
    fc.assert(fc.property(fc.array(tabChurnCommand, { maxLength: 300 }), runAgainstModel), { numRuns: 200 })
  }, 30_000)

  it('agrees over long command sequences', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { minLength: 1000, maxLength: 2000 }), runAgainstModel),
      { numRuns: 15 },
    )
  }, 60_000)
})

describe('event integrity, immutability and replay readiness', () => {
  it('logs frozen, chained events whose commands replay to the identical log and state', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { maxLength: 150 }), (commands) => {
        const engine = new NavigationEngine()
        const states: BrowserState[] = []
        for (const command of commands) {
          engine.dispatch(command)
          states.push(engine.state)
        }
        const log = engine.log
        expect(Object.isFrozen(log)).toBe(true)
        log.forEach((event, i) => {
          expect(event.seq).toBe(i + 1)
          expect(isDeepFrozen(event)).toBe(true)
          if (i > 0) expect(event.stateDigestBefore).toBe(log[i - 1]!.stateDigestAfter)
          // Earlier states were not changed by later commands.
          expect(isDeepFrozen(states[i])).toBe(true)
          expect(stateDigest(states[i]!)).toBe(event.stateDigestAfter)
        })

        // Replay the logged commands after a JSON round trip (as if persisted).
        const replay = new NavigationEngine()
        for (const event of log) replay.dispatch(JSON.parse(JSON.stringify(event.command)) as unknown)
        expect(replay.log).toEqual(log)
        expect(replay.state).toEqual(engine.state)
      }),
      { numRuns: 100 },
    )
  })
})

type Corruption = 'redirect-link' | 'delete-tab' | 'active-missing' | 'head-missing'

describe('corrupted states', () => {
  it('are always detected, rejected by applyCommand unchanged, and refused by the constructor', () => {
    fc.assert(
      fc.property(
        fc.array(tabChurnCommand, { maxLength: 80 }),
        fc.constantFrom<Corruption>('redirect-link', 'delete-tab', 'active-missing', 'head-missing'),
        fc.nat(),
        fc.nat(),
        fc.constantFrom('nextId', 'prevId'),
        navigationCommand,
        (commands, corruption, from, to, link, next) => {
          const setup = new NavigationEngine()
          for (const command of commands) setup.dispatch(command)
          const state = cloneState(setup.state)
          const order = tabOrder(state)
          const victim = order[from % order.length]!
          switch (corruption) {
            case 'redirect-link': {
              const node = hashMapGet(state.tabs, victim)!
              // A different existing tab (possibly the node itself) or a missing tab.
              const targets: TabId[] = [...order.filter((id) => id !== node[link]), 'tab-999']
              node[link] = targets[to % targets.length]!
              break
            }
            case 'delete-tab':
              hashMapDelete(state.tabs, victim)
              break
            case 'active-missing':
              state.activeTabId = 'tab-999'
              break
            case 'head-missing':
              state.headTabId = 'tab-999'
              break
          }

          expect(validateState(state)).not.toEqual([])
          const result = applyCommand(state, next)
          expect(result.outcome).toBe('rejected')
          expect(result.reason).toBe('CORRUPTED_STATE')
          expect(result.state).toBe(state)
          expect(() => new NavigationEngine(state)).toThrow(InvalidStateError)
        },
      ),
      { numRuns: 300 },
    )
  })
})
