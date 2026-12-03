import { describe, expect, it } from 'vitest'
import { stateDigest } from '../engine/digest'
import { NavigationEngine } from '../engine/engine'
import { getNavigationGraph } from '../engine/queries'
import { diagnoseSession, resumeSession } from '../engine/recovery'
import { ReplayTimeline, captureSession, getNavigationGraphAt, replaySession } from '../engine/replay'
import {
  AlternativeSession,
  compareSessions,
  computeFingerprint,
  forkSession,
  openAlternativeSession,
  validateLineage,
} from '../engine/whatIf'
import type { BrowserState } from '../types/browser'
import type { AlternativeSessionRecord, ForkLineage, ForkOptions, SessionComparison } from '../types/whatIf'
import { RECOVERY_SCRIPT, injectSessionFault, injectStateFault, recordScript } from './support/faults'

const N = RECOVERY_SCRIPT.length
const NEW_URL = 'https://alt.test/'

function fork(source: unknown, options: ForkOptions = {}): AlternativeSession {
  const result = forkSession(source, options)
  if (!result.ok) throw new Error(`fork failed: ${result.failure.code} ${result.failure.message}`)
  return result.alternative
}

function compare(left: Parameters<typeof compareSessions>[0], right: Parameters<typeof compareSessions>[1], options?: Parameters<typeof compareSessions>[2]): SessionComparison {
  const result = compareSessions(left, right, options)
  if (!result.ok) throw new Error(`compare failed: ${result.failure.code} ${result.failure.message}`)
  return result.comparison
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen)
}

/** Everything observable about an engine, as JSON, to prove it was not modified. */
function fingerprintOf(engine: NavigationEngine): string {
  return JSON.stringify({ session: captureSession(engine), state: engine.state })
}

describe('forking', () => {
  it.each([0, 9, 13, N])('forks at position %i with the exact verified state as its own event 0', (position) => {
    const { engine: parent, states } = recordScript()
    const alt = fork(parent, { position })
    expect(alt.initialState).toEqual(states[position])
    expect(alt.state).toEqual(states[position])
    expect(alt.log).toEqual([])
    expect(alt.state.counters).toEqual(states[position]!.counters)
    expect(alt.lineage.parent).toMatchObject({
      position,
      eventCount: N,
      verification: 'FULL_SESSION',
      verifiedThrough: N,
      initialStateDigest: parent.initialStateDigest,
      prefixEventDigest: position === 0 ? parent.initialStateDigest : parent.log[position - 1]!.eventDigest,
    })
    expect(alt.lineage.forkStateDigest).toBe(stateDigest(states[position]!))
  })

  it('forks at the latest position by default', () => {
    const { engine: parent } = recordScript()
    expect(fork(parent).lineage.parent.position).toBe(N)
  })

  it('accepts an engine, a session record (also after JSON), a timeline or an alternative as the source', () => {
    const { engine: parent, session, states } = recordScript()
    const timeline = new ReplayTimeline(session, { checkpointInterval: 4 })
    const sources: unknown[] = [parent, session, JSON.parse(JSON.stringify(session)), timeline]
    for (const source of sources) expect(fork(source, { position: 13 }).state).toEqual(states[13])
    const alt = fork(parent, { position: 13 })
    expect(fork(alt).state).toEqual(states[13])
  })

  it('forks a session that started from a custom initial state', () => {
    const custom = recordScript().states[13]!
    const { engine: parent } = recordScript(RECOVERY_SCRIPT.slice(13), custom)
    const alt = fork(parent, { position: 0 })
    expect(alt.initialState).toEqual(custom)
    expect(alt.lineage.parent.initialStateDigest).toBe(stateDigest(custom))
  })

  it('rejects invalid positions and options', () => {
    const { engine: parent } = recordScript()
    for (const position of [-1, 1.5, N + 1, Number.NaN, 'x']) {
      const result = forkSession(parent, { position: position as number })
      expect(result.ok || result.failure.code).toBe('INVALID_POSITION')
    }
    for (const options of [{ id: '' }, { id: 'x'.repeat(201) }, { label: 7 }, { verify: 'SOMETIMES' }, { parentId: '' }]) {
      const result = forkSession(parent, options as ForkOptions)
      expect(result.ok || result.failure.code).toBe('INVALID_OPTIONS')
    }
  })

  it('refuses unverifiable sources instead of partially recovering them', () => {
    const { session } = recordScript()
    const damaged = injectSessionFault(session, 'OUTCOME', 15).session
    const full = forkSession(damaged, { position: 5 })
    expect(full.ok || full.failure).toMatchObject({ code: 'SOURCE_UNVERIFIED', replayFailure: { position: 16 } })

    const prefix = forkSession(damaged, { position: 5, verify: 'PREFIX' })
    if (!prefix.ok) throw new Error('prefix fork should verify events 1..5')
    expect(prefix.alternative.lineage.parent).toMatchObject({ verification: 'PREFIX', verifiedThrough: 5, eventCount: N })

    const beyond = forkSession(damaged, { position: 17, verify: 'PREFIX' })
    expect(beyond.ok || beyond.failure.code).toBe('SOURCE_UNVERIFIED')
    const version = forkSession(injectSessionFault(session, 'VERSION', 0).session)
    expect(version.ok || version.failure.replayFailure?.code).toBe('UNSUPPORTED_VERSION')
    expect(forkSession(null).ok).toBe(false)
  })
})

describe('isolation', () => {
  it('runs all nine commands in the alternative without touching the parent', () => {
    const { engine: parent } = recordScript()
    const before = fingerprintOf(parent)
    const parentState = parent.state
    const alt = fork(parent, { position: 13 }) // tab-1 and tab-2 (active), branch-4 in tab-2
    const outcomes = [
      { type: 'RESTORE_BRANCH', branchId: 'branch-4' },
      { type: 'VISIT', url: NEW_URL },
      { type: 'BACK' },
      { type: 'FORWARD' },
      { type: 'OPEN_TAB', url: NEW_URL },
      { type: 'PREVIOUS_TAB' },
      { type: 'NEXT_TAB' },
      { type: 'SWITCH_TAB', tabId: 'tab-1' },
      { type: 'CLOSE_TAB', tabId: 'tab-3' },
    ].map((command) => alt.dispatch(command).outcome)
    expect(outcomes).toEqual(Array(9).fill('applied'))
    expect(alt.log.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(fingerprintOf(parent)).toBe(before)
    expect(parent.state).toBe(parentState)
    expect(parent.log).toHaveLength(N)
  })

  it('keeps sibling alternatives independent of each other', () => {
    const { engine: parent, states } = recordScript()
    const a = fork(parent, { position: 9, id: 'a' })
    const b = fork(parent, { position: 9, id: 'b' })
    a.dispatch({ type: 'VISIT', url: NEW_URL })
    const aSnapshot = fingerprintOf(a.engine)
    b.dispatch({ type: 'OPEN_TAB' })
    b.dispatch({ type: 'VISIT', url: 'https://other.test/' })
    expect(fingerprintOf(a.engine)).toBe(aSnapshot)
    expect(a.state).not.toEqual(b.state)
    expect(a.initialState).toEqual(states[9])
    expect(b.initialState).toEqual(states[9])
  })

  it('creates nested forks with chained lineage', () => {
    const { engine: parent } = recordScript()
    const first = fork(parent, { position: 13, id: 'alt-1', label: 'first' })
    first.dispatch({ type: 'VISIT', url: NEW_URL })
    const second = fork(first, { id: 'alt-2' })
    expect(second.initialState).toEqual(first.state)
    expect(second.lineage).toMatchObject({ id: 'alt-2', depth: 2, parent: { id: 'alt-1', position: 1, initialStateDigest: first.initialStateDigest } })
    expect(second.lineage.parentLineage).toEqual(first.lineage)
    expect(first.lineage.depth).toBe(1)
  })

  it('is deterministic: identical forks have identical lineage and behaviour', () => {
    const { engine: parent } = recordScript()
    const x = fork(parent, { position: 9 })
    const y = fork(parent, { position: 9 })
    expect(x.lineage).toEqual(y.lineage)
    expect(x.lineage.idSource).toBe('DERIVED')
    expect(x.lineage.id).toBe(`fork-${x.lineage.fingerprint}`)
    expect(x.dispatch({ type: 'VISIT', url: NEW_URL })).toEqual(y.dispatch({ type: 'VISIT', url: NEW_URL }))
    const named = fork(parent, { position: 9, id: 'mine' })
    expect(named.lineage).toMatchObject({ id: 'mine', idSource: 'CALLER', fingerprint: x.lineage.fingerprint })
  })
})

describe('lineage', () => {
  function lineage(): ForkLineage {
    const { engine: parent } = recordScript()
    const first = fork(parent, { position: 13, id: 'alt-1' })
    first.dispatch({ type: 'VISIT', url: NEW_URL })
    return fork(first, { id: 'alt-2', label: 'nested' }).lineage
  }

  it('is frozen, valid and JSON-compatible', () => {
    const value = lineage()
    expect(isDeepFrozen(value)).toBe(true)
    expect(validateLineage(value)).toEqual([])
    expect(JSON.parse(JSON.stringify(value))).toEqual(value)
  })

  it('reports malformed or inconsistent lineage', () => {
    const tamper = (edit: (l: Record<string, any>) => void) => {
      const copy = JSON.parse(JSON.stringify(lineage())) as Record<string, any>
      edit(copy)
      return validateLineage(copy)
    }
    expect(validateLineage(null).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.depth = 5 }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.fingerprint = '0000000000000000' }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.parent.prefixEventDigest = 'xyz' }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.parent.position = l.parent.eventCount + 1 }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.parent.id = 'someone-else' }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.parentLineage.forkStateDigest = '0000000000000000' }).length).toBeGreaterThan(0)
    expect(tamper((l) => { l.parentLineage.parent.verification = 'PREFIX' }).length).toBeGreaterThan(0)
  })
})

describe('replay compatibility', () => {
  it('captures, replays and inspects alternative histories with the existing replay engine', () => {
    const { engine: parent } = recordScript()
    const alt = fork(parent, { position: 9 })
    const states: BrowserState[] = [alt.state]
    for (const command of [{ type: 'VISIT', url: NEW_URL }, { type: 'BACK' }, { type: 'RESTORE_BRANCH', branchId: 'branch-2' }, { type: 'OPEN_TAB' }]) {
      alt.dispatch(command)
      states.push(alt.state)
    }
    const record = JSON.parse(JSON.stringify(alt.capture())) as AlternativeSessionRecord
    expect(record.lineage).toEqual(alt.lineage)
    expect(alt.verify().ok).toBe(true)
    const replayed = replaySession(record.session)
    expect(replayed.ok && replayed.state).toEqual(alt.state)
    const timeline = new ReplayTimeline(record.session, { checkpointInterval: 2 })
    states.forEach((state, position) => {
      const result = timeline.stateAt(position)
      expect(result.ok && result.state).toEqual(state)
      const graph = getNavigationGraphAt(record.session, position, 'tab-1')
      expect(graph.ok && graph.graph).toEqual(getNavigationGraph(state, 'tab-1'))
    })
  })
})

describe('recovery compatibility', () => {
  function setup() {
    const { engine: parent } = recordScript()
    const alt = fork(parent, { position: 13, id: 'alt' })
    alt.dispatch({ type: 'VISIT', url: NEW_URL })
    alt.dispatch({ type: 'OPEN_TAB' })
    return { parent, alt, record: alt.capture() }
  }

  it('recovers a damaged alternative state and resumes it with its own history and lineage', () => {
    const { parent, alt, record } = setup()
    const damaged = injectStateFault(alt.state, 'BROKEN_TAB_LINK')
    expect(diagnoseSession(record.session, { currentState: damaged }).status).toBe('FULLY_RECOVERED')
    const opened = openAlternativeSession(JSON.parse(JSON.stringify(record)), { currentState: damaged, parent })
    if (!opened.ok) throw new Error(opened.code)
    expect(opened.recovery.status).toBe('FULLY_RECOVERED')
    expect(opened.provenance).toBe('VERIFIED')
    expect(opened.alternative.lineage).toEqual(alt.lineage)
    expect(opened.alternative.log).toEqual(alt.log)
    expect(opened.alternative.dispatch({ type: 'BACK' }).seq).toBe(3)
    const resumed = resumeSession(record.session)
    expect(resumed.ok && resumed.engine.log).toEqual(alt.log)
  })

  it('reports provenance as unverified without the parent and refuses a wrong parent', () => {
    const { record } = setup()
    const opened = openAlternativeSession(record)
    expect(opened.ok && opened.provenance).toBe('UNVERIFIED')
    const stranger = recordScript(RECOVERY_SCRIPT.slice(0, 5)).engine
    const wrong = openAlternativeSession(record, { parent: stranger })
    expect(wrong.ok || wrong.code).toBe('PROVENANCE_MISMATCH')
  })

  it('refuses a self-consistent lineage that anchors to the right parent prefix but a different fork state', () => {
    const { parent } = setup()
    const other = fork(parent, { position: 9 })
    other.dispatch({ type: 'VISIT', url: NEW_URL })
    const record = JSON.parse(JSON.stringify(other.capture())) as AlternativeSessionRecord
    // Re-anchor the lineage at parent position 13 while keeping the (position 9) fork state.
    const parentAt13 = { ...record.lineage.parent, position: 13, prefixEventDigest: parent.log[12]!.eventDigest }
    const fingerprint = computeFingerprint(parentAt13, record.lineage.forkStateDigest, null)
    const forged: AlternativeSessionRecord = { ...record, lineage: { ...record.lineage, parent: parentAt13, fingerprint, id: `fork-${fingerprint}` } }
    expect(validateLineage(forged.lineage)).toEqual([])
    expect(openAlternativeSession(forged)).toMatchObject({ ok: true, provenance: 'UNVERIFIED' })
    expect(openAlternativeSession(forged, { parent })).toMatchObject({ ok: false, code: 'PROVENANCE_MISMATCH' })
  })

  it('refuses invalid lineage, mismatched lineage and unrecoverable sessions', () => {
    const { parent, record } = setup()
    const broken = { ...record, lineage: { ...record.lineage, depth: 9 } }
    expect(openAlternativeSession(broken)).toMatchObject({ ok: false, code: 'INVALID_LINEAGE' })
    const otherLineage = fork(parent, { position: 9 }).lineage
    expect(openAlternativeSession({ ...record, lineage: otherLineage })).toMatchObject({ ok: false, code: 'LINEAGE_MISMATCH' })
    const corrupted = { ...record, session: injectSessionFault(record.session, 'OUTCOME', 1).session }
    const result = openAlternativeSession(corrupted)
    expect(result).toMatchObject({ ok: false, code: 'NOT_RECOVERABLE' })
    expect(!result.ok && result.recovery?.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
    expect(openAlternativeSession({ format: 'x' })).toMatchObject({ ok: false, code: 'INVALID_RECORD' })
  })
})

describe('session comparison', () => {
  it('compares a parent with its fork through verified lineage', () => {
    const { engine: parent } = recordScript()
    const alt = fork(parent, { position: 13 })
    alt.dispatch({ type: 'VISIT', url: NEW_URL })
    const c = compare(parent, alt)
    expect(c.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'LINEAGE', ancestry: 'VERIFIED_LINEAGE', commonAncestor: { source: 'left', position: 13 } })
    expect(c.left).toMatchObject({ position: N, eventCount: N, verification: 'LIVE_ENGINE', lineage: null })
    expect(c.right).toMatchObject({ position: 1, eventCount: 1, lineage: { depth: 1 } })
    expect(c.entries.createdRight.map((e) => [e.entry, e.url])).toEqual([[{ scope: 'right', id: 'entry-10' }, NEW_URL]])
    // The parent closed tab-1 after the fork point: its inherited entries are gone on the left only.
    expect(c.entries.removedOnLeft.length).toBeGreaterThan(0)
    expect(c.tabs.find((t) => t.tab.id === 'tab-1')).toMatchObject({ tab: { scope: 'shared' }, presentIn: 'right' })
  })

  it('never matches identical raw IDs allocated independently after divergence', () => {
    const { engine: parent } = recordScript()
    const a = fork(parent, { position: 13, id: 'a' })
    const b = fork(parent, { position: 13, id: 'b' })
    a.dispatch({ type: 'VISIT', url: 'https://left.test/' })
    b.dispatch({ type: 'VISIT', url: 'https://right.test/' })
    a.dispatch({ type: 'OPEN_TAB' })
    b.dispatch({ type: 'OPEN_TAB' })
    const c = compare(a, b)
    expect(c.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'CONTENT_PREFIX', ancestry: 'CLAIMED_COMMON_FORK', commonAncestor: { position: 0 } })
    expect(c.entries.createdLeft.map((e) => [e.entry, e.url])).toEqual([
      [{ scope: 'left', id: 'entry-10' }, 'https://left.test/'],
      [{ scope: 'left', id: 'entry-11' }, 'about:blank'],
    ])
    expect(c.entries.createdRight.map((e) => e.entry)).toEqual([{ scope: 'right', id: 'entry-10' }, { scope: 'right', id: 'entry-11' }])
    const tab3 = c.tabs.filter((t) => t.tab.id === 'tab-3')
    expect(tab3.map((t) => [t.tab.scope, t.presentIn])).toEqual([['left', 'left'], ['right', 'right']])
    expect(c.activeTab).toEqual({ left: { scope: 'left', id: 'tab-3' }, right: { scope: 'right', id: 'tab-3' }, same: false })
    const tab2 = c.tabs.find((t) => t.tab.id === 'tab-2')!
    expect(tab2).toMatchObject({ presentIn: 'both', sameCurrentEntry: false })
    expect(tab2.sharedPathLength).toBe(2) // x and z are inherited; the new pages differ
  })

  it('treats identical post-fork events as a shared content prefix, and only those', () => {
    const { engine: parent } = recordScript()
    const a = fork(parent, { position: 13 })
    const b = fork(parent, { position: 13 })
    for (const alt of [a, b]) alt.dispatch({ type: 'VISIT', url: NEW_URL })
    a.dispatch({ type: 'VISIT', url: 'https://left.test/' })
    b.dispatch({ type: 'VISIT', url: 'https://right.test/' })
    const c = compare(a, b)
    expect(c.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'CONTENT_PREFIX', commonAncestor: { position: 1 } })
    // entry-10 came from the identical first event on both sides; entry-11 was created independently.
    expect(c.entries.createdLeft.map((e) => e.entry)).toEqual([{ scope: 'left', id: 'entry-11' }])
    expect(c.entries.createdRight.map((e) => [e.entry, e.url])).toEqual([[{ scope: 'right', id: 'entry-11' }, 'https://right.test/']])
  })

  it('compares unrelated histories without claiming shared identity', () => {
    const left = recordScript(RECOVERY_SCRIPT.slice(0, 3)).engine
    const right = new NavigationEngine(recordScript().states[13])
    const c = compare(left, right)
    expect(c.relationship).toMatchObject({ kind: 'UNRELATED', basis: null, commonAncestor: null })
    expect(c.entries.shared).toBe(0)
    expect(c.tabs.every((t) => t.tab.scope !== 'shared')).toBe(true)
    expect(c.tabs.some((t) => t.presentIn === 'both')).toBe(false)
    // Content can still be compared without identity: both happen to show c.test.
    expect(c.currentUrls.common).toEqual(['https://c.test/'])
  })

  it('needs the parent to relate siblings forked at different positions', () => {
    const { engine: parent } = recordScript()
    const early = fork(parent, { position: 9 })
    const late = fork(parent, { position: 13 })
    const alone = compare(early, late)
    expect(alone.relationship.kind).toBe('UNRELATED')
    expect(alone.relationship.explanation).toMatch(/same parent/)
    const withParent = compare(early, late, { context: [parent] })
    expect(withParent.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'LINEAGE', commonAncestor: { source: 'context:0', position: 9 } })
  })

  it('distinguishes equal states with different lineage', () => {
    const { engine: parent } = recordScript()
    const at13 = fork(parent, { position: 13 })
    const at14 = fork(parent, { position: 14 }) // event 14 is a no-op FORWARD
    expect(at13.state).toEqual(at14.state)
    const c = compare(at13, at14)
    // Identical content, but different fork points and no parent supplied: ancestry is not established.
    expect(c.relationship).toMatchObject({ kind: 'EQUIVALENT_CONTENT', ancestry: 'NOT_ESTABLISHED', lineageEqual: false })
    expect(c.left.stateDigest).toBe(c.right.stateDigest)
    expect(c.left.lineage!.fingerprint).not.toBe(c.right.lineage!.fingerprint)
    expect(compare(at13, at14, { context: [parent] }).relationship).toMatchObject({ kind: 'SHARED_HISTORY', ancestry: 'VERIFIED_LINEAGE' })
  })

  it('does not treat identical content of independently created sessions as shared ancestry', () => {
    const first = recordScript(RECOVERY_SCRIPT.slice(0, 8)).engine
    const second = recordScript(RECOVERY_SCRIPT.slice(0, 8)).engine
    expect(first.log).toEqual(second.log)
    const c = compare(first, second)
    expect(c.relationship).toMatchObject({ kind: 'EQUIVALENT_CONTENT', basis: 'CONTENT_PREFIX', ancestry: 'NOT_ESTABLISHED', commonAncestor: { position: 8 } })
    expect(c.relationship.explanation).toMatch(/not .*ancestry/)
    expect(compare(first, first).relationship).toMatchObject({ kind: 'SHARED_HISTORY', ancestry: 'SAME_SOURCE' })
  })

  it('compares two positions of the same session', () => {
    const { session } = recordScript()
    const c = compare({ source: session, position: 9 }, { source: session, position: 13 })
    expect(c.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'CONTENT_PREFIX', ancestry: 'SAME_SOURCE', commonAncestor: { position: 9 } })
    expect(c.left.verification).toBe('REPLAY_VERIFIED')
    expect(c.entries.createdLeft).toEqual([])
    expect(c.entries.createdRight.length).toBe(3)
  })

  it('does not modify either side and returns frozen, JSON-compatible results', () => {
    const { engine: parent } = recordScript()
    const alt = fork(parent, { position: 13 })
    alt.dispatch({ type: 'VISIT', url: NEW_URL })
    const before = [fingerprintOf(parent), fingerprintOf(alt.engine)]
    const c = compare(parent, alt)
    expect([fingerprintOf(parent), fingerprintOf(alt.engine)]).toEqual(before)
    expect(isDeepFrozen(c)).toBe(true)
    expect(JSON.parse(JSON.stringify(c))).toEqual(c)
    expect(compare(parent, alt)).toEqual(c)
  })

  it('reports invalid comparison inputs', () => {
    const { engine: parent, session } = recordScript()
    expect(compareSessions(parent, { source: session, position: N + 1 })).toMatchObject({ ok: false, failure: { code: 'INVALID_POSITION', side: 'right' } })
    expect(compareSessions(null, parent)).toMatchObject({ ok: false, failure: { side: 'left' } })
  })
})
