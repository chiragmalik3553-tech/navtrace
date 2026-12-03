import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { InvalidStateError, NavigationEngine, applyCommand, cloneState } from '../engine/engine'
import { hashMapDelete, hashMapGet } from '../engine/hashMap'
import { getActivePath, getNavigationGraph } from '../engine/queries'
import { validateState } from '../engine/validator'
import type { TabId } from '../types/browser'
import type { NavigationEntry } from '../types/history'
import { drive, navigationCommand, tabChurnCommand } from './support/generators'
import { tabOrder } from './support/view'

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

describe('engine vs. independent reference model', () => {
  it('agrees on outcomes, histories, archive, parents and identifiers after every command', () => {
    fc.assert(fc.property(fc.array(navigationCommand, { size: 'max', maxLength: 200 }), (commands) => { drive(commands, true) }), { numRuns: 300 })
  }, 30_000)

  it('agrees under heavy random opening, closing and switching of tabs', () => {
    fc.assert(fc.property(fc.array(tabChurnCommand, { size: 'max', maxLength: 300 }), (commands) => { drive(commands, true) }), { numRuns: 200 })
  }, 30_000)

  it('agrees over long command sequences', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { size: 'max', minLength: 1000, maxLength: 2000 }), (commands) => { drive(commands, true) }),
      { numRuns: 15 },
    )
  }, 60_000)

  it('exercises restoration: the generators produce applied restorations', () => {
    const sample = fc.sample(fc.array(navigationCommand, { size: 'max', minLength: 200, maxLength: 200 }), { numRuns: 20, seed: 42 })
    const applied = sample.map((commands) => drive(commands, false).engine.log.filter((e) => e.commandType === 'RESTORE_BRANCH' && e.outcome === 'applied').length)
    expect(applied.reduce((a, b) => a + b, 0)).toBeGreaterThan(100)
  })
})

describe('navigation graph', () => {
  it('matches the model tree for every open tab', () => {
    fc.assert(
      fc.property(fc.array(navigationCommand, { size: 'max', maxLength: 150 }), (commands) => {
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
      fc.property(fc.array(navigationCommand, { size: 'max', maxLength: 150 }), (commands) => {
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
        fc.array(tabChurnCommand, { size: 'max', maxLength: 80 }),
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
      fc.property(fc.array(navigationCommand, { size: 'max', minLength: 20, maxLength: 120 }), fc.nat(), fc.nat(), (commands, a, b) => {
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
