import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import {
  InvalidStateError,
  NavigationEngine,
  applyCommand,
  cloneState,
  createInitialState,
  executeCommand,
} from '../engine/engine'
import { createHashMap, hashMapGet, hashMapKeys, hashMapSet } from '../engine/hashMap'
import { validateState } from '../engine/validator'
import type { BrowserState } from '../types/browser'
import type { Command, NavigationEvent } from '../types/events'
import type { NavigationEntry } from '../types/history'

const A = 'https://a.test/'
const B = 'https://b.test/'

const SCRIPT: unknown[] = [
  { type: 'VISIT', url: A },
  { type: 'VISIT', url: B },
  { type: 'BACK' },
  { type: 'OPEN_TAB', url: A },
  { type: 'NEXT_TAB' },
  { type: 'VISIT', url: 'https://c.test/' },
  { type: 'BOGUS' },
  { type: 'CLOSE_TAB', tabId: 'tab-2' },
  { type: 'FORWARD' },
  { type: 'CLOSE_TAB' },
]

function run(commands: unknown[]): NavigationEngine {
  const engine = new NavigationEngine()
  for (const command of commands) engine.dispatch(command)
  return engine
}

describe('initial state', () => {
  it('is structurally valid with deterministic identifiers', () => {
    const state = createInitialState()
    expect(validateState(state)).toEqual([])
    expect(state.activeTabId).toBe('tab-1')
    expect(state.headTabId).toBe('tab-1')
    expect(hashMapGet(state.tabs, 'tab-1')!.history.current).toBe('entry-1')
    expect(state.counters).toEqual({ nextTabId: 2, nextEntryId: 2, nextBranchId: 1 })
  })
})

describe('command validation', () => {
  it.each([[null], [undefined], ['VISIT'], [42], [[]], [{}], [{ type: 7 }]])(
    'rejects the malformed command %j',
    (command) => {
      const engine = new NavigationEngine()
      const event = engine.dispatch(command)
      expect(event.outcome).toBe('rejected')
      expect(event.reason).toBe('MALFORMED_COMMAND')
      expect(event.commandType).toBeNull()
    },
  )

  it('rejects an unknown command type', () => {
    const event = new NavigationEngine().dispatch({ type: 'RELOAD' })
    expect(event.reason).toBe('UNKNOWN_COMMAND_TYPE')
    expect(event.commandType).toBeNull()
  })
})

describe('transactional dispatch', () => {
  it('preserves the exact previous state object after every rejected or no-op command', () => {
    const engine = run([{ type: 'VISIT', url: A }])
    const before = engine.state
    const digest = stateDigest(before)
    for (const command of [
      { type: 'VISIT', url: '' },
      { type: 'FORWARD' },
      { type: 'CLOSE_TAB' },
      { type: 'SWITCH_TAB', tabId: 'tab-4' },
      { type: 'NEXT_TAB' },
      { type: 'NOPE' },
    ]) {
      const event = engine.dispatch(command)
      expect(event.outcome).not.toBe('applied')
      expect(engine.state).toBe(before)
      expect(event.stateDigestAfter).toBe(digest)
    }
  })

  it('never mutates the state it was given', () => {
    const state = createInitialState()
    const snapshot = cloneState(state)
    applyCommand(state, { type: 'VISIT', url: A })
    applyCommand(state, { type: 'OPEN_TAB' })
    expect(state).toEqual(snapshot)
  })

  it('deep-freezes committed states', () => {
    const engine = run([{ type: 'VISIT', url: A }])
    const node = hashMapGet(engine.state.tabs, 'tab-1')!
    expect(Object.isFrozen(engine.state)).toBe(true)
    expect(() => node.history.back.push('entry-99')).toThrow(TypeError)
  })

  it('rejects a candidate that breaks a structural invariant and keeps the previous state', () => {
    const state = createInitialState()
    const faulty = (candidate: BrowserState, command: Command) => {
      const result = executeCommand(candidate, command)
      hashMapGet(candidate.tabs, 'tab-1')!.nextId = 'tab-9'
      return result
    }
    const result = applyCommand(state, { type: 'VISIT', url: A }, faulty)
    expect(result.outcome).toBe('rejected')
    expect(result.reason).toBe('INVARIANT_VIOLATION')
    expect(result.state).toBe(state)
    expect(result.validation.candidate).toBe('invalid')
    expect(result.validation.violations.some((v) => v.kind === 'structural')).toBe(true)
  })

  it('rejects a structurally valid candidate that breaks a transition rule', () => {
    // BACK is executed as a no-op on the history while claiming success:
    // the result is a perfectly valid state, but not the one BACK requires.
    const state = run([{ type: 'VISIT', url: A }]).state
    const lazy = (_candidate: BrowserState, _command: Command) =>
      ({ kind: 'applied', target: 'tab-1' }) as const
    const result = applyCommand(state, { type: 'BACK' }, lazy)
    expect(result.reason).toBe('INVARIANT_VIOLATION')
    expect(result.validation.violations.every((v) => v.kind === 'transition')).toBe(true)
    expect(result.state).toBe(state)
  })

  it('rejects a no-op that nevertheless changed the candidate', () => {
    const state = createInitialState()
    const sneaky = (candidate: BrowserState, _command: Command) => {
      candidate.counters.nextEntryId++
      return { kind: 'noop', reason: 'BACK_STACK_EMPTY', target: 'tab-1' } as const
    }
    const result = applyCommand(state, { type: 'BACK' }, sneaky)
    expect(result.reason).toBe('INVARIANT_VIOLATION')
    expect(result.state).toBe(state)
  })

  it('reports an executor exception as EXECUTION_ERROR', () => {
    const state = createInitialState()
    const result = applyCommand(state, { type: 'BACK' }, () => {
      throw new Error('boom')
    })
    expect(result.reason).toBe('EXECUTION_ERROR')
    expect(result.state).toBe(state)
  })
})

describe('already-corrupted input state', () => {
  function corrupted(): BrowserState {
    const state = cloneState(createInitialState())
    hashMapGet(state.tabs, 'tab-1')!.prevId = 'tab-7'
    return state
  }

  it('rejects every command and reports the pre-state as invalid', () => {
    const state = corrupted()
    const result = applyCommand(state, { type: 'VISIT', url: A })
    expect(result.outcome).toBe('rejected')
    expect(result.reason).toBe('CORRUPTED_STATE')
    expect(result.validation.preState).toBe('invalid')
    expect(result.validation.candidate).toBe('not-evaluated')
    expect(result.validation.violations.length).toBeGreaterThan(0)
    expect(result.state).toBe(state)
  })

  it('leaves the corrupted state invalid after rejecting the command', () => {
    const state = corrupted()
    const result = applyCommand(state, { type: 'NEXT_TAB' })
    expect(validateState(result.state)).not.toEqual([])
  })

  it('terminates on cyclic object references inside the state', () => {
    const state = corrupted()
    const node = hashMapGet(state.tabs, 'tab-1')! as unknown as Record<string, unknown>
    node.history = node
    const entry = hashMapGet(state.entries, 'entry-1')! as unknown as Record<string, unknown>
    entry.parentId = entry
    expect(validateState(state).length).toBeGreaterThan(0)
    expect(applyCommand(state, { type: 'BACK' }).reason).toBe('CORRUPTED_STATE')
    expect(stateDigest(state)).toBe('unreadable')
  })

  it('does not throw when the state is missing whole sections', () => {
    const state = { ...cloneState(createInitialState()), tabs: undefined } as unknown as BrowserState
    const result = applyCommand(state, { type: 'BACK' })
    expect(result.reason).toBe('CORRUPTED_STATE')
  })
})

describe('constructor state boundary', () => {
  it('copies a supplied valid state: later caller mutations do not reach the engine', () => {
    const supplied = cloneState(run([{ type: 'VISIT', url: A }]).state)
    const engine = new NavigationEngine(supplied)
    const digest = stateDigest(engine.state)
    hashMapGet(supplied.entries, 'entry-2')!.url = 'https://mutated.test/'
    supplied.counters.nextEntryId = 1
    hashMapGet(supplied.tabs, 'tab-1')!.history.back.length = 0
    expect(stateDigest(engine.state)).toBe(digest)
    expect(validateState(engine.state)).toEqual([])
  })

  it('freezes its own copy and does not freeze the caller object', () => {
    const supplied = cloneState(createInitialState())
    const engine = new NavigationEngine(supplied)
    expect(engine.state).not.toBe(supplied)
    expect(Object.isFrozen(engine.state)).toBe(true)
    expect(Object.isFrozen(hashMapGet(engine.state.tabs, 'tab-1')!.history.back)).toBe(true)
    expect(Object.isFrozen(supplied)).toBe(false)
  })

  it('does not carry over unknown extra fields, so they cannot alias caller objects', () => {
    const supplied = cloneState(createInitialState())
    const extra = { note: 'caller-owned' }
    Object.assign(hashMapGet(supplied.entries, 'entry-1')!, { extra })
    const engine = new NavigationEngine(supplied)
    expect(hashMapGet(engine.state.entries, 'entry-1')).toEqual({
      id: 'entry-1', tabId: 'tab-1', url: 'about:blank', parentId: null,
    })
    expect(Object.isFrozen(extra)).toBe(false)
  })

  it('rejects an invalid supplied state with InvalidStateError listing the violations', () => {
    const supplied = cloneState(createInitialState())
    hashMapGet(supplied.tabs, 'tab-1')!.prevId = 'tab-7'
    let thrown: unknown
    try {
      new NavigationEngine(supplied)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(InvalidStateError)
    expect((thrown as InvalidStateError).violations.map((v) => v.code)).toContain('BROKEN_TAB_LINK')
  })

  it('rejects a supplied state that is not even shaped like a state', () => {
    expect(() => new NavigationEngine({} as BrowserState)).toThrow(InvalidStateError)
    expect(() => new NavigationEngine(null as unknown as BrowserState)).toThrow(InvalidStateError)
  })

  it('accepts another engine state as a starting point without sharing it', () => {
    const source = run(SCRIPT)
    const copy = new NavigationEngine(source.state)
    expect(copy.state).toEqual(source.state)
    expect(copy.state).not.toBe(source.state)
    expect(copy.log).toEqual([])
  })
})

describe('immutability of committed data', () => {
  it('rejects mutation of counters, histories, archived branches and entries', () => {
    const engine = run([{ type: 'VISIT', url: A }, { type: 'BACK' }, { type: 'VISIT', url: B }])
    const { state } = engine
    const branch = state.archive[0]!
    expect(() => { state.counters.nextEntryId = 1 }).toThrow(TypeError)
    expect(() => { hashMapGet(state.tabs, 'tab-1')!.history.forward.push('entry-1') }).toThrow(TypeError)
    expect(() => { branch.entryIds.pop() }).toThrow(TypeError)
    expect(() => { state.archive.pop() }).toThrow(TypeError)
    expect(() => { hashMapGet(state.entries, 'entry-1')!.url = B }).toThrow(TypeError)
    expect(() => { state.entries.buckets[0]!.length = 0 }).toThrow(TypeError)
  })

  it('rejects mutation of the log array, event payloads and validation results', () => {
    const engine = run([{ type: 'VISIT', url: A }, { type: 'VISIT', url: '' }])
    const log = engine.log as NavigationEvent[]
    expect(() => { log.length = 0 }).toThrow(TypeError)
    expect(() => { log.push(log[0]!) }).toThrow(TypeError)
    expect(engine.log).toHaveLength(2)
    const event = engine.log[0]!
    expect(() => { (event.command as { url: string }).url = B }).toThrow(TypeError)
    expect(() => { event.tabs.target = 'tab-9' }).toThrow(TypeError)
    expect(() => { event.validation.violations.push({ kind: 'structural', code: 'X', message: '' }) }).toThrow(TypeError)
  })

  it('keeps earlier log snapshots unchanged when more commands are dispatched', () => {
    const engine = run([{ type: 'VISIT', url: A }])
    const earlier = engine.log
    engine.dispatch({ type: 'BACK' })
    expect(earlier).toHaveLength(1)
    expect(engine.log).toHaveLength(2)
  })
})

describe('command snapshot and replay consistency', () => {
  function replayOutcome(command: unknown): [string, string | null] {
    const event = new NavigationEngine().dispatch(command)
    return [event.outcome, event.reason]
  }

  it('logs an own "__proto__" key as data, so the logged command replays identically', () => {
    const input: unknown = JSON.parse('{"__proto__":{"type":"VISIT","url":"https://evil.test/"}}')
    const event = new NavigationEngine().dispatch(input)
    expect([event.outcome, event.reason]).toEqual(['rejected', 'MALFORMED_COMMAND'])
    expect(Object.getPrototypeOf(event.command)).toBe(Object.prototype)
    expect((event.command as Record<string, unknown>).type).toBeUndefined()
    expect(replayOutcome(event.command)).toEqual(['rejected', 'MALFORMED_COMMAND'])
    expect(replayOutcome(JSON.parse(JSON.stringify(event.command)))).toEqual(['rejected', 'MALFORMED_COMMAND'])
  })

  it('ignores inherited properties when parsing', () => {
    const inherited = Object.create({ type: 'BACK' }) as unknown
    expect(applyCommand(createInitialState(), inherited).reason).toBe('MALFORMED_COMMAND')
  })

  it('logs and rejects a command whose getter throws instead of throwing', () => {
    const engine = new NavigationEngine()
    const hostile = { get type(): string { throw new Error('getter') } }
    const event = engine.dispatch(hostile)
    expect([event.outcome, event.reason]).toEqual(['rejected', 'MALFORMED_COMMAND'])
    expect(engine.log).toHaveLength(1)
    expect(applyCommand(createInitialState(), hostile).reason).toBe('MALFORMED_COMMAND')
  })

  it('executes exactly the command it logs, even if the input changes between reads', () => {
    let reads = 0
    const unstable = { type: 'VISIT', get url() { reads++; return reads === 1 ? A : 'not a url' } }
    const event = new NavigationEngine().dispatch(unstable)
    expect(replayOutcome(event.command)).toEqual([event.outcome, event.reason])
  })
})

describe('event log', () => {
  it('records every attempt with contiguous sequence numbers', () => {
    const engine = run(SCRIPT)
    expect(engine.log.map((event) => event.seq)).toEqual(SCRIPT.map((_, i) => i + 1))
    expect(engine.log.map((event) => event.command)).toEqual(SCRIPT)
  })

  it('records applied, no-op and rejected outcomes with reasons', () => {
    const engine = run([{ type: 'VISIT', url: A }, { type: 'FORWARD' }, { type: 'VISIT', url: '' }])
    expect(engine.log.map((e) => [e.outcome, e.reason])).toEqual([
      ['applied', null],
      ['noop', 'FORWARD_STACK_EMPTY'],
      ['rejected', 'INVALID_URL'],
    ])
    expect(engine.log[0]!.validation).toEqual({ preState: 'valid', candidate: 'valid', violations: [] })
  })

  it('chains state digests from one event to the next', () => {
    const engine = run(SCRIPT)
    for (let i = 1; i < engine.log.length; i++) {
      expect(engine.log[i]!.stateDigestBefore).toBe(engine.log[i - 1]!.stateDigestAfter)
    }
    expect(engine.log.at(-1)!.stateDigestAfter).toBe(stateDigest(engine.state))
  })

  it('records the relevant tab identifiers', () => {
    const engine = run([{ type: 'OPEN_TAB' }])
    expect(engine.log[0]!.tabs).toEqual({ activeBefore: 'tab-1', target: 'tab-2', activeAfter: 'tab-2' })
  })

  it('stores a copy of the command, not the caller object', () => {
    const command = { type: 'VISIT', url: A }
    const engine = new NavigationEngine()
    engine.dispatch(command)
    command.url = B
    expect(engine.log[0]!.command).toEqual({ type: 'VISIT', url: A })
  })

  it('freezes logged events', () => {
    const engine = run([{ type: 'BACK' }])
    expect(Object.isFrozen(engine.log[0])).toBe(true)
  })
})

describe('state digest', () => {
  it('is independent of hash-map capacity and object key order', () => {
    const state = run(SCRIPT).state
    const rebuilt = cloneState(state)
    const roomy = createHashMap<NavigationEntry>(256)
    for (const key of [...hashMapKeys(state.entries)].reverse()) {
      const e = hashMapGet(state.entries, key)!
      hashMapSet(roomy, key, { parentId: e.parentId, url: e.url, tabId: e.tabId, id: e.id })
    }
    rebuilt.entries = roomy
    expect(rebuilt.entries.buckets.length).not.toBe(state.entries.buckets.length)
    expect(validateState(rebuilt)).toEqual([])
    expect(stateDigest(rebuilt)).toBe(stateDigest(state))
  })

  it('changes when any logical field changes', () => {
    const state = run(SCRIPT).state
    const variants: ((s: BrowserState) => void)[] = [
      (s) => { s.counters.nextBranchId++ },
      (s) => { hashMapGet(s.entries, 'entry-1')!.url = 'https://z.test/' },
      (s) => { s.headTabId = 'tab-3' },
      (s) => { hashMapGet(s.tabs, s.activeTabId)!.history.back.reverse() },
    ]
    const digests = variants.map((mutate) => {
      const copy = cloneState(state)
      mutate(copy)
      return stateDigest(copy)
    })
    expect(new Set([stateDigest(state), ...digests]).size).toBe(variants.length + 1)
  })
})

describe('determinism', () => {
  it('produces identical states and logs for identical command sequences', () => {
    const first = run(SCRIPT)
    const second = run(SCRIPT)
    expect(second.state).toEqual(first.state)
    expect(second.log).toEqual(first.log)
  })

  it('gives equal digests for equal states and different digests for different states', () => {
    const a = run(SCRIPT).state
    const b = run(SCRIPT).state
    expect(stateDigest(a)).toBe(stateDigest(b))
    expect(stateDigest(a)).not.toBe(stateDigest(createInitialState()))
  })
})
