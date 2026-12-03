/**
 * Test-only fault injection. Every fault is applied to an independently
 * owned copy (cloneState or a JSON copy); live engine state and captured
 * sessions are never modified.
 */
import { NavigationEngine, cloneState } from '../../engine/engine'
import { hashMapDelete, hashMapGet } from '../../engine/hashMap'
import { captureSession } from '../../engine/replay'
import type { BrowserState } from '../../types/browser'
import type { NavigationEvent } from '../../types/events'
import type { EntryId } from '../../types/history'
import type { ReplaySession } from '../../types/replay'

/** Navigation, nested and sibling restoration, two tabs, no-ops, rejections and malformed input. */
export const RECOVERY_SCRIPT: unknown[] = [
  { type: 'VISIT', url: 'https://a.test/' },
  { type: 'VISIT', url: 'https://b.test/' },
  { type: 'VISIT', url: 'https://c.test/' },
  { type: 'BACK' },
  { type: 'VISIT', url: 'https://d.test/' }, // branch-1: fork B, [C]
  { type: 'BACK' },
  { type: 'BACK' },
  { type: 'VISIT', url: 'https://e.test/' }, // branch-2: fork A, [B, D]
  { type: 'RESTORE_BRANCH', branchId: 'branch-1' }, // nested restoration
  { type: 'OPEN_TAB', url: 'https://x.test/' },
  { type: 'VISIT', url: 'https://y.test/' },
  { type: 'BACK' },
  { type: 'VISIT', url: 'https://z.test/' }, // tab-2 branch
  { type: 'FORWARD' }, // no-op
  { type: 'VISIT', url: '' }, // rejected
  { type: 'SWITCH_TAB', tabId: 'tab-1' },
  { type: 'RESTORE_BRANCH', branchId: 'branch-2' }, // sibling switch in tab-1
  { type: 'CLOSE_TAB' }, // closes tab-1 (active)
  { type: 'CLOSE_TAB' }, // rejected: last tab
  null, // malformed
]

/** Runs commands and records the live state after each one as the independent expectation. */
export function recordScript(commands: unknown[] = RECOVERY_SCRIPT, initial?: BrowserState) {
  const engine = new NavigationEngine(initial)
  const states: BrowserState[] = [engine.state]
  for (const command of commands) {
    engine.dispatch(command)
    states.push(engine.state)
  }
  return { engine, states, session: captureSession(engine) }
}

export type StateFault =
  | 'BROKEN_TAB_LINK'
  | 'MISSING_ACTIVE_TAB'
  | 'MISSING_ENTRY'
  | 'INVALID_COUNTER'
  | 'ANCESTRY_CYCLE'
  | 'HISTORY_STACK'
  | 'BRANCH_REFERENCE'
  | 'VALID_BUT_WRONG'

export const STATE_FAULTS: StateFault[] = [
  'BROKEN_TAB_LINK', 'MISSING_ACTIVE_TAB', 'MISSING_ENTRY', 'INVALID_COUNTER',
  'ANCESTRY_CYCLE', 'HISTORY_STACK', 'BRANCH_REFERENCE', 'VALID_BUT_WRONG',
]

/** Returns a corrupted, independently owned copy of `state`. The input is not modified. */
export function injectStateFault(state: BrowserState, fault: StateFault): BrowserState {
  if (fault === 'VALID_BUT_WRONG') {
    // Structurally valid, but not the state the session history produces.
    const divergent = new NavigationEngine(state)
    divergent.dispatch({ type: 'VISIT', url: 'https://divergent.test/' })
    return cloneState(divergent.state)
  }
  const copy = cloneState(state)
  const tab = hashMapGet(copy.tabs, copy.activeTabId)!
  const { history } = tab
  switch (fault) {
    case 'BROKEN_TAB_LINK':
      tab.nextId = 'tab-999'
      break
    case 'MISSING_ACTIVE_TAB':
      copy.activeTabId = 'tab-999'
      break
    case 'MISSING_ENTRY':
      hashMapDelete(copy.entries, history.current)
      break
    case 'INVALID_COUNTER':
      copy.counters.nextEntryId = 1
      break
    case 'ANCESTRY_CYCLE': {
      const root = history.back[0] ?? history.current
      hashMapGet(copy.entries, root)!.parentId = history.current // root's parent is its own descendant (or itself)
      break
    }
    case 'HISTORY_STACK':
      if (history.back.length >= 2) history.back.reverse()
      else history.back.push(history.current) // current referenced twice
      break
    case 'BRANCH_REFERENCE':
      if (copy.archive.length > 0) copy.archive[0]!.forkEntryId = 'entry-99999' as EntryId
      else copy.counters.nextBranchId = 0
      break
  }
  return copy
}

export type SessionFault =
  | 'OUTCOME'
  | 'STATE_DIGEST_AFTER'
  | 'COMMAND'
  | 'MISSING_EVENT'
  | 'DUPLICATE_EVENT'
  | 'REORDERED_EVENTS'
  | 'TRUNCATED'
  | 'EVENT_COUNT'
  | 'FINAL_DIGEST'
  | 'INITIAL_STATE'
  | 'INITIAL_DIGEST'
  | 'VERSION'
  | 'NOT_A_SESSION'

export const SESSION_FAULTS: SessionFault[] = [
  'OUTCOME', 'STATE_DIGEST_AFTER', 'COMMAND', 'MISSING_EVENT', 'DUPLICATE_EVENT', 'REORDERED_EVENTS',
  'TRUNCATED', 'EVENT_COUNT', 'FINAL_DIGEST', 'INITIAL_STATE', 'INITIAL_DIGEST', 'VERSION', 'NOT_A_SESSION',
]

/** What recovery must conclude about a faulted session. */
export type FaultExpectation =
  | { scope: 'EVENT'; verified: number }
  | { scope: 'ENVELOPE'; verified: number }
  | { scope: 'UNRECOVERABLE' }

export type MutableSession = ReplaySession & { events: (NavigationEvent & Record<string, unknown>)[] }

/** A mutable JSON copy of a session. */
export function copySession(session: ReplaySession): MutableSession {
  return JSON.parse(JSON.stringify(session)) as MutableSession
}

/**
 * Returns a faulted JSON copy of `session` (fault at event `index`, which
 * must be < events.length) and what recovery must conclude.
 */
export function injectSessionFault(session: ReplaySession, fault: SessionFault, index: number): { session: MutableSession; expect: FaultExpectation } {
  const copy = copySession(session)
  const events = copy.events
  const n = events.length
  const event = events[index]!
  const atEvent = (verified: number): FaultExpectation => ({ scope: 'EVENT', verified })
  switch (fault) {
    case 'OUTCOME':
      event.outcome = event.outcome === 'applied' ? 'noop' : 'applied'
      return { session: copy, expect: atEvent(index) }
    case 'STATE_DIGEST_AFTER':
      event.stateDigestAfter = event.stateDigestAfter === '0000000000000000' ? '1111111111111111' : '0000000000000000'
      return { session: copy, expect: atEvent(index) }
    case 'COMMAND':
      event.command = JSON.stringify(event.command) === '{"type":"BACK"}' ? { type: 'FORWARD' } : { type: 'BACK' }
      return { session: copy, expect: atEvent(index) }
    case 'MISSING_EVENT':
      events.splice(index, 1)
      copy.eventCount--
      // Removing the last event leaves every remaining event valid: only the footer can tell.
      return { session: copy, expect: index === n - 1 ? { scope: 'ENVELOPE', verified: n - 1 } : atEvent(index) }
    case 'DUPLICATE_EVENT':
      events.splice(index, 0, structuredClone(event))
      copy.eventCount++
      return { session: copy, expect: atEvent(index + 1) }
    case 'REORDERED_EVENTS':
      if (index + 1 < n) [events[index], events[index + 1]] = [events[index + 1]!, event]
      else event.seq += 1
      return { session: copy, expect: atEvent(index) }
    case 'TRUNCATED':
      events.splice(index)
      copy.eventCount = events.length
      return { session: copy, expect: { scope: 'ENVELOPE', verified: index } }
    case 'EVENT_COUNT':
      copy.eventCount++
      return { session: copy, expect: { scope: 'ENVELOPE', verified: n } }
    case 'FINAL_DIGEST':
      copy.finalEventDigest = '0000000000000000'
      return { session: copy, expect: { scope: 'ENVELOPE', verified: n } }
    case 'INITIAL_STATE':
      copy.initialState.activeTabId = 'tab-999'
      return { session: copy, expect: { scope: 'UNRECOVERABLE' } }
    case 'INITIAL_DIGEST':
      copy.initialStateDigest = '0000000000000000'
      return { session: copy, expect: { scope: 'UNRECOVERABLE' } }
    case 'VERSION':
      copy.semanticsVersion = 99
      return { session: copy, expect: { scope: 'UNRECOVERABLE' } }
    case 'NOT_A_SESSION':
      ;(copy as { format: string }).format = 'something-else'
      return { session: copy, expect: { scope: 'UNRECOVERABLE' } }
  }
}
