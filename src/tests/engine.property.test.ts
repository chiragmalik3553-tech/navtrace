import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { InvalidStateError, NavigationEngine, applyCommand, cloneState } from '../engine/engine'
import { hashMapDelete, hashMapGet } from '../engine/hashMap'
import { getActivePath, getNavigationGraph } from '../engine/queries'
import { validateState } from '../engine/validator'
import type { BrowserState, TabId, TabNode } from '../types/browser'
import type { EntryId, NavigationEntry } from '../types/history'
import {
  INVALID_URLS,
  MALFORMED_BRANCH_IDS,
  MALFORMED_TAB_IDS,
  type Model,
  PADDED_URLS,
  VALID_URLS,
  WELL_FORMED_TAB_IDS,
  initialModel,
  modelStep,
} from './support/referenceModel'
import { tabOrder } from './support/view'

/**
 * A generated command. `{ type: 'RESTORE_BRANCH', pick: n }` is resolved at
 * run time to a branch ID taken from the reference model's archive (usually
 * one of the active tab's branches, sometimes another tab's), so that
 * restorations actually happen instead of nearly always being unknown.
 */
type GeneratedCommand = Record<string, unknown> | null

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

const branchIdInput = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 12 }).map((n) => `branch-${n}`), weight: 3 },
  { arbitrary: fc.constantFrom(...MALFORMED_BRANCH_IDS), weight: 1 },
)

interface Weights {
  visit: number
  back: number
  forward: number
  open: number
  close: number
  switchTab: number
  cycle: number
  restore: number
  bogus: number
}

function commandArb(w: Weights, maxTab: number): fc.Arbitrary<GeneratedCommand> {
  const tabId = tabIdInput(maxTab)
  return fc.oneof(
    { arbitrary: urlInput.map((url) => ({ type: 'VISIT', url })), weight: w.visit },
    { arbitrary: fc.constant({ type: 'BACK' }), weight: w.back },
    { arbitrary: fc.constant({ type: 'FORWARD' }), weight: w.forward },
    { arbitrary: fc.option(urlInput, { nil: undefined }).map((url) => (url === undefined ? { type: 'OPEN_TAB' } : { type: 'OPEN_TAB', url })), weight: w.open },
    { arbitrary: fc.option(tabId, { nil: undefined }).map((id) => (id === undefined ? { type: 'CLOSE_TAB' } : { type: 'CLOSE_TAB', tabId: id })), weight: w.close },
    { arbitrary: tabId.map((id) => ({ type: 'SWITCH_TAB', tabId: id })), weight: w.switchTab },
    { arbitrary: fc.constantFrom({ type: 'NEXT_TAB' }, { type: 'PREVIOUS_TAB' }), weight: w.cycle },
    { arbitrary: fc.nat().map((pick) => ({ type: 'RESTORE_BRANCH', pick })), weight: w.restore * 3 },
    { arbitrary: branchIdInput.map((branchId) => ({ type: 'RESTORE_BRANCH', branchId })), weight: w.restore },
    { arbitrary: fc.constantFrom({ type: 'RELOAD' }, { type: 'visit', url: VALID_URLS[0] }, null), weight: w.bogus },
  )
}

/** History-heavy mix with frequent back/forward/restore, which grows branch trees. */
const navigationCommand = commandArb({ visit: 6, back: 5, forward: 2, open: 1, close: 1, switchTab: 2, cycle: 2, restore: 2, bogus: 1 }, 8)
/** Tab-heavy mix: many tabs opened and closed in random orders. */
const tabChurnCommand = commandArb({ visit: 2, back: 1, forward: 1, open: 5, close: 5, switchTab: 3, cycle: 3, restore: 1, bogus: 0 }, 40)

function resolve(command: GeneratedCommand, model: Model): unknown {
  if (command === null || command.type !== 'RESTORE_BRANCH' || !('pick' in command)) return command
  const pick = command.pick as number
  const activeTab = model.tabs[model.active]!.id
  const own = model.archive.filter((b) => b.tabId === activeTab)
  const pool = own.length > 0 && pick % 5 !== 0 ? own : model.archive
  return { type: 'RESTORE_BRANCH', branchId: pool.length > 0 ? pool[pick % pool.length]!.id : `branch-${(pick % 12) + 1}` }
}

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

/**
 * Runs generated commands through an engine and the model side by side.
 * With `check`, compares them after every command.
 */
function drive(commands: GeneratedCommand[], check: boolean): { engine: NavigationEngine; model: Model; states: BrowserState[] } {
  const engine = new NavigationEngine()
  const model = initialModel()
  const states: BrowserState[] = []
  commands.forEach((generated, i) => {
    const command = resolve(generated, model)
    const before = engine.state
    const event = engine.dispatch(command)
    const expected = modelStep(model, command)
    states.push(engine.state)
    if (!check) return
    expect({ outcome: event.outcome, reason: event.reason }).toEqual(expected)
    expect(event.seq).toBe(i + 1)
    if (event.outcome === 'applied') expect(validateState(engine.state)).toEqual([])
    else expect(engine.state).toBe(before)
    expect(project(engine.state)).toEqual(model)
  })
  return { engine, model, states }
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

describe('engine vs. independent reference model', () => {
  it('agrees on outcomes, histories, archive, parents and identifiers after every command', () => {
    fc.assert(fc.property(fc.array(navigationCommand, { maxLength: 200 }), (commands) => { drive(commands, true) }), { numRuns: 300 })
  }, 30_000)

  it('agrees under heavy random opening, closing and switching of tabs', () => {
    fc.assert(fc.property(fc.array(tabChurnCommand, { maxLength: 300 }), (commands) => { drive(commands, true) }), { numRuns: 200 })
  }, 30_000)

  it('agrees over long command sequences', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { minLength: 1000, maxLength: 2000 }), (commands) => { drive(commands, true) }),
      { numRuns: 15 },
    )
  }, 60_000)

  it('exercises restoration: the generators produce applied restorations', () => {
    const sample = fc.sample(fc.array(navigationCommand, { minLength: 200, maxLength: 200 }), { numRuns: 20, seed: 42 })
    const applied = sample.map((commands) => drive(commands, false).engine.log.filter((e) => e.commandType === 'RESTORE_BRANCH' && e.outcome === 'applied').length)
    expect(applied.reduce((a, b) => a + b, 0)).toBeGreaterThan(100)
  })
})

describe('navigation graph', () => {
  it('matches the model tree for every open tab', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { maxLength: 150 }), (commands) => {
        const { engine, model } = drive(commands, false)
        for (const tab of model.tabs) {
          const graph = getNavigationGraph(engine.state, tab.id as TabId)!
          const branches = model.archive.filter((b) => b.tabId === tab.id)
          const expected = new Map<string, [string, string | null]>()
          tab.history.forEach((e, i) => expected.set(e.id, [i < tab.index ? 'back' : i === tab.index ? 'current' : 'forward', null]))
          for (const b of branches) for (const e of b.entries) expected.set(e.id, ['archived', b.id])

          expect(new Map(graph.nodes.map((n) => [n.id, [n.status, n.branchId]]))).toEqual(expected)
          const depth = new Map(graph.nodes.map((n) => [n.id, n.depth]))
          expect(graph.edges).toHaveLength(graph.nodes.length - 1)
          for (const node of graph.nodes) {
            expect(node.parentId).toBe(model.parents[node.id])
            if (node.parentId !== null) expect(node.depth).toBe(depth.get(node.parentId)! + 1)
          }
          expect(getActivePath(engine.state, tab.id as TabId)!.entries.map((e) => e.id)).toEqual(tab.history.map((e) => e.id))
          expect(isDeepFrozen(graph)).toBe(true)
        }
      }),
      { numRuns: 150 },
    )
  })
})

describe('event integrity, immutability and replay readiness', () => {
  it('logs frozen, chained events whose commands replay to the identical log and state', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { maxLength: 150 }), (commands) => {
        const { engine, states } = drive(commands, false)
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
          const state = cloneState(drive(commands, false).engine.state)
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

  it('detects any parent link redirected to create an ancestry cycle', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { minLength: 20, maxLength: 120 }), fc.nat(), fc.nat(), (commands, a, b) => {
        const state = cloneState(drive(commands, false).engine.state)
        const all = state.entries.buckets.flat().map((e) => e.value)
        const child = all[a % all.length]!
        // Make `child` the parent of one of its own ancestors (or of itself).
        const ancestors: NavigationEntry[] = []
        for (let e: NavigationEntry | undefined = child; e; e = e.parentId ? hashMapGet(state.entries, e.parentId) : undefined) ancestors.push(e)
        const victim = ancestors[b % ancestors.length]!
        victim.parentId = child.id
        expect(validateState(state).length).toBeGreaterThan(0)
        expect(applyCommand(state, { type: 'BACK' }).reason).toBe('CORRUPTED_STATE')
      }),
      { numRuns: 200 },
    )
  })
})
