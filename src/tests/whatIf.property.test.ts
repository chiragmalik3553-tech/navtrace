import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../engine/digest'
import type { NavigationEngine } from '../engine/engine'
import { hashMapGet } from '../engine/hashMap'
import { captureSession } from '../engine/replay'
import {
  type AlternativeSession,
  compareSessions,
  forkSession,
  openAlternativeSession,
  validateLineage,
  verifyForkProvenance,
} from '../engine/whatIf'
import type { BrowserState } from '../types/browser'
import type { SessionComparison } from '../types/whatIf'
import { drive, navigationCommand, project } from './support/generators'

const parentCommands = fc.array(navigationCommand, { size: 'max', maxLength: 80 })
const alternativeCommands = fc.array(navigationCommand, { size: 'max', maxLength: 40 })

function fork(source: unknown, position: number): AlternativeSession {
  const result = forkSession(source, { position })
  if (!result.ok) throw new Error(`fork failed: ${result.failure.code}`)
  return result.alternative
}

function snapshot(engine: NavigationEngine): string {
  return JSON.stringify({ session: captureSession(engine), state: engine.state })
}

/** Soundness: an identifier reported as shared must denote identical content on both sides. */
function expectSharedIdsSound(c: SessionComparison, left: BrowserState, right: BrowserState): void {
  for (const tab of c.tabs) {
    for (const ref of [...(tab.left?.path ?? []), ...(tab.right?.path ?? [])]) {
      if (ref.scope !== 'shared') continue
      const l = hashMapGet(left.entries, ref.id as never)
      const r = hashMapGet(right.entries, ref.id as never)
      if (l && r) expect(canonicalJson(l)).toBe(canonicalJson(r))
    }
  }
  // Every entry below the common ancestor's counter that exists on both sides (live or archived)
  // is treated as shared, so it must be the same entry.
  const boundary = c.relationship.commonAncestor?.counters.nextEntryId ?? 0
  for (const { value: entry } of left.entries.buckets.flat()) {
    const other = hashMapGet(right.entries, entry.id)
    if (Number(entry.id.slice(6)) < boundary && other) expect(canonicalJson(other)).toBe(canonicalJson(entry))
  }
  const created = [...c.entries.createdLeft, ...c.entries.createdRight]
  expect(created.every((e) => e.entry.scope !== 'shared')).toBe(true)
  const ancestor = c.relationship.commonAncestor
  for (const e of c.entries.createdLeft) expect(Number(e.entry.id.slice(6))).toBeGreaterThanOrEqual(ancestor?.counters.nextEntryId ?? 0)
}

describe('forking randomized sessions', () => {
  it('forks the exact historical state, runs like the reference model, and never touches the parent', () => {
    fc.assert(
      fc.property(parentCommands, fc.nat(), alternativeCommands, (commands, pick, altCommands) => {
        const parent = drive(commands, false)
        const expected = [parent.engine.initialState, ...parent.states]
        const before = snapshot(parent.engine)
        const position = pick % (commands.length + 1)

        const alt = fork(parent.engine, position)
        expect(alt.initialState).toEqual(expected[position])
        drive(altCommands, true, alt.engine, project(alt.state)) // checked against the independent model
        expect(alt.log).toHaveLength(altCommands.length)
        expect(alt.verify().ok).toBe(true)
        expect(snapshot(parent.engine)).toBe(before)

        const result = compareSessions(parent.engine, alt)
        if (!result.ok) throw new Error(result.failure.code)
        expect(result.comparison.relationship.kind).toBe('SHARED_HISTORY')
        expectSharedIdsSound(result.comparison, parent.engine.state, alt.state)
        expect(snapshot(parent.engine)).toBe(before)
      }),
      { numRuns: 100 },
    )
  }, 60_000)

  it('keeps sibling alternatives isolated and compares them soundly', () => {
    fc.assert(
      fc.property(parentCommands, fc.nat(), alternativeCommands, alternativeCommands, (commands, pick, aCommands, bCommands) => {
        const parent = drive(commands, false)
        const position = pick % (commands.length + 1)
        const a = fork(parent.engine, position)
        const b = fork(parent.engine, position)
        drive(aCommands, true, a.engine, project(a.state))
        const aSnapshot = snapshot(a.engine)
        drive(bCommands, true, b.engine, project(b.state))
        expect(snapshot(a.engine)).toBe(aSnapshot)

        const result = compareSessions(a, b)
        if (!result.ok) throw new Error(result.failure.code)
        expect(result.comparison.relationship).toMatchObject({ kind: 'SHARED_HISTORY', basis: 'CONTENT_PREFIX' })
        expectSharedIdsSound(result.comparison, a.state, b.state)
      }),
      { numRuns: 100 },
    )
  }, 60_000)

  it('chains nested forks with valid lineage and verifiable provenance', () => {
    fc.assert(
      fc.property(parentCommands, fc.nat(), alternativeCommands, fc.nat(), alternativeCommands, (commands, p1, cmds1, p2, cmds2) => {
        const parent = drive(commands, false)
        const first = fork(parent.engine, p1 % (commands.length + 1))
        drive(cmds1, false, first.engine, project(first.state))
        const second = fork(first, p2 % (cmds1.length + 1))
        drive(cmds2, false, second.engine, project(second.state))

        expect(validateLineage(second.lineage)).toEqual([])
        expect(second.lineage.depth).toBe(2)
        expect(verifyForkProvenance(first, parent.engine).verified).toBe(true)
        expect(verifyForkProvenance(second, first).verified).toBe(true)

        const opened = openAlternativeSession(JSON.parse(JSON.stringify(second.capture())), { parent: first })
        expect(opened.ok && opened.provenance).toBe('VERIFIED')
        expect(opened.ok && opened.alternative.state).toEqual(second.state)

        const result = compareSessions(parent.engine, second, { context: [first] })
        if (!result.ok) throw new Error(result.failure.code)
        expect(result.comparison.relationship.kind).toBe('SHARED_HISTORY')
        expectSharedIdsSound(result.comparison, parent.engine.state, second.state)
      }),
      { numRuns: 100 },
    )
  }, 60_000)
})
