/**
 * Shared fast-check generators and the engine-vs-model driver used by the
 * property-based tests.
 */
import fc from 'fast-check'
import { expect } from 'vitest'
import { NavigationEngine } from '../../engine/engine'
import { validateState } from '../../engine/validator'
import type { BrowserState, TabNode } from '../../types/browser'
import type { EntryId, NavigationEntry } from '../../types/history'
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
} from './referenceModel'
import { tabOrder } from './view'

/**
 * A generated command. `{ type: 'RESTORE_BRANCH', pick: n }` is resolved at
 * run time to a branch ID taken from the reference model's archive (usually
 * one of the active tab's branches, sometimes another tab's), so that
 * restorations actually happen instead of nearly always being unknown.
 */
export type GeneratedCommand = Record<string, unknown> | null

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
export const navigationCommand = commandArb({ visit: 6, back: 5, forward: 2, open: 1, close: 1, switchTab: 2, cycle: 2, restore: 2, bogus: 1 }, 8)
/** Tab-heavy mix: many tabs opened and closed in random orders. */
export const tabChurnCommand = commandArb({ visit: 2, back: 1, forward: 1, open: 5, close: 5, switchTab: 3, cycle: 3, restore: 1, bogus: 0 }, 40)

export function resolve(command: GeneratedCommand, model: Model): unknown {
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
export function project(state: BrowserState): Model {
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
export function drive(
  commands: GeneratedCommand[],
  check: boolean,
  engine: NavigationEngine = new NavigationEngine(),
  model: Model = initialModel(),
): { engine: NavigationEngine; model: Model; states: BrowserState[] } {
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
