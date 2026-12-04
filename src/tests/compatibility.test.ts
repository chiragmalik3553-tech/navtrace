/**
 * Format and digest compatibility with session records captured by the
 * engine BEFORE the Phase 7B optimizations (src/tests/fixtures, generated
 * from commit 99a03a0). These records must keep replaying, recovering,
 * reopening and importing with exactly the recorded digests.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../engine/digest'
import { NavigationEngine } from '../engine/engine'
import { acceptPartialRecovery, diagnoseSession, resumeSession } from '../engine/recovery'
import { ReplayTimeline, captureSession, replaySession } from '../engine/replay'
import { openAlternativeSession } from '../engine/whatIf'
import { openSessionStore } from '../storage/sessionStore'
import type { BrowserState } from '../types/browser'
import type { ReplaySession } from '../types/replay'
import type { StorageResult } from '../types/storage'
import type { AlternativeSessionRecord } from '../types/whatIf'
import alternativeRecord from './fixtures/alternative.record.json?raw'
import deepSession from './fixtures/deep-120.session.json?raw'
import exportDocument from './fixtures/export.json?raw'
import manifestText from './fixtures/manifest.json?raw'
import mixedSession from './fixtures/mixed-160.session.json?raw'
import scriptSession from './fixtures/script.session.json?raw'

const FILES: Record<string, string> = {
  'alternative.record.json': alternativeRecord,
  'deep-120.session.json': deepSession,
  'export.json': exportDocument,
  'manifest.json': manifestText,
  'mixed-160.session.json': mixedSession,
  'script.session.json': scriptSession,
}
const text = (name: string) => FILES[name]!
const fixture = <T>(name: string) => JSON.parse(text(name)) as T

interface Expected {
  eventCount: number
  initialStateDigest: string
  finalEventDigest: string
  finalStateDigest: string
  eventDigests: string[]
  fingerprint?: string
}
const manifest = fixture<Record<string, Expected>>('manifest.json')
const SESSIONS = ['script.session.json', 'mixed-160.session.json', 'deep-120.session.json']

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

describe('pre-optimization session records', () => {
  for (const name of SESSIONS) {
    describe(name, () => {
      const session = fixture<ReplaySession>(name)
      const expected = manifest[name]!

      it('replays with exactly the recorded digests', () => {
        const result = replaySession(session)
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.eventCount).toBe(expected.eventCount)
        expect(result.eventDigest).toBe(expected.finalEventDigest)
        expect(result.stateDigest).toBe(expected.finalStateDigest)
        expect(session.events.map((event) => event.eventDigest)).toEqual(expected.eventDigests)
      })

      it('regenerates byte-identical events when its commands are dispatched again', () => {
        const engine = new NavigationEngine(session.initialState as BrowserState)
        expect(engine.initialStateDigest).toBe(expected.initialStateDigest)
        for (const event of session.events) engine.dispatch(event.command)
        expect(JSON.stringify(captureSession(engine))).toBe(JSON.stringify(session))
      })

      it('is diagnosed HEALTHY and resumes into an engine that re-captures the identical record', () => {
        expect(diagnoseSession(session).status).toBe('HEALTHY')
        const resumed = resumeSession(session)
        expect(resumed.ok).toBe(true)
        if (!resumed.ok) return
        expect(JSON.stringify(captureSession(resumed.engine))).toBe(text(name).trim())
        const next = resumed.engine.dispatch({ type: 'VISIT', url: 'https://after-resume.test/' })
        expect(next.seq).toBe(expected.eventCount + 1)
        expect(replaySession(captureSession(resumed.engine)).ok).toBe(true)
      })

      it('answers historical queries with the recorded per-event state digests', () => {
        const timeline = new ReplayTimeline(session, { checkpointInterval: 25 })
        for (const position of [0, 1, Math.floor(expected.eventCount / 3), expected.eventCount - 1, expected.eventCount]) {
          const at = timeline.stateAt(position)
          expect(at.ok).toBe(true)
          if (!at.ok) continue
          const recorded = position === 0 ? expected.initialStateDigest : session.events[position - 1]!.stateDigestAfter
          expect(at.stateDigest).toBe(recorded)
        }
      })

      it('offers partial recovery at the damaged event of a modified copy', () => {
        const damaged = JSON.parse(text(name)) as { events: { command: unknown }[] }
        const at = Math.floor(expected.eventCount / 2)
        damaged.events[at]!.command = { type: 'VISIT', url: 'https://tampered.test/' }
        const result = diagnoseSession(damaged)
        expect(result.status).toBe('PARTIAL_RECOVERY_AVAILABLE')
        expect(result.verifiedPosition).toBe(at)
        const accepted = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: at })
        expect(accepted.engine.log.map((event) => event.eventDigest)).toEqual(expected.eventDigests.slice(0, at))
      })
    })
  }

  it('reopens the pre-optimization alternative record with verified provenance', () => {
    const record = fixture<AlternativeSessionRecord>('alternative.record.json')
    const parent = fixture<ReplaySession>('mixed-160.session.json')
    const opened = openAlternativeSession(record, { parent })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.provenance).toBe('VERIFIED')
    expect(opened.alternative.lineage.fingerprint).toBe(manifest['alternative.record.json']!.fingerprint)
    expect(canonicalJson(opened.alternative.capture())).toBe(canonicalJson(record))
  })

  it('imports the pre-optimization export document unchanged', async () => {
    let n = 0
    const store = value(await openSessionStore({ indexedDB: new IDBFactory(), generateId: () => `id-${++n}`, now: null }))
    const imported = value(await store.importRecords(text('export.json')))
    expect(imported.imported.map((m) => m.id).sort()).toEqual(['alt', 'parent'])
    const parent = value(await store.load('parent'))
    expect(parent.status).toBe('HEALTHY')
    expect(JSON.stringify(captureSession(parent.engine!))).toBe(text('mixed-160.session.json').trim())
    const alt = value(await store.load('alt'))
    expect(alt.provenance).toBe('VERIFIED')
    expect(canonicalJson(alt.alternative!.capture())).toBe(canonicalJson(fixture('alternative.record.json')))
    // The stored records are byte-identical to the exported ones.
    const exported = JSON.parse(text('export.json')) as { records: unknown[] }
    expect(canonicalJson(value(await store.exportRecords()).records)).toBe(canonicalJson(exported.records))
    store.close()
  })
})
