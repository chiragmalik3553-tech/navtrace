/**
 * Randomized persistence round trips against fake-indexeddb (an in-memory
 * IndexedDB implementation for Node; not a browser storage benchmark).
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { captureSession, verifySession } from '../engine/replay'
import { forkSession } from '../engine/whatIf'
import { serializeExport } from '../storage/exchange'
import { openSessionStore } from '../storage/sessionStore'
import type { StorageResult } from '../types/storage'
import { drive, navigationCommand, project } from './support/generators'

const sessions = fc.array(navigationCommand, { size: 'max', maxLength: 60 })
const continuations = fc.array(navigationCommand, { size: 'max', maxLength: 20 })

function value<T>(result: StorageResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

async function freshStore() {
  let n = 0
  return value(await openSessionStore({ indexedDB: new IDBFactory(), generateId: () => `id-${++n}`, now: null }))
}

describe('persistence round trips', () => {
  it('saves, loads and continues random sessions exactly like the uninterrupted original', async () => {
    await fc.assert(
      fc.asyncProperty(sessions, continuations, async (commands, later) => {
        const store = await freshStore()
        const original = drive(commands, false)
        const before = JSON.stringify(captureSession(original.engine))
        value(await store.save(original.engine, { id: 's' }))
        expect(JSON.stringify(captureSession(original.engine))).toBe(before)

        const loaded = value(await store.load('s'))
        expect(loaded.status).toBe('HEALTHY')
        const resumed = loaded.engine!
        expect(resumed.log).toEqual(original.engine.log)
        expect(resumed.state).toEqual(original.engine.state)

        // Continue both with the same resolved commands.
        drive(later, false, original.engine, original.model)
        for (const event of original.engine.log.slice(commands.length)) resumed.dispatch(event.command)
        expect(resumed.log).toEqual(original.engine.log)
        expect(verifySession(captureSession(resumed)).ok).toBe(true)

        // Updating with the continuation keeps the record consistent.
        value(await store.update('s', resumed, { expectedRevision: 1 }))
        expect(value(await store.load('s')).engine!.state).toEqual(original.engine.state)
        store.close()
      }),
      { numRuns: 40 },
    )
  }, 60_000)

  it('exports and imports random normal and alternative sessions without loss', async () => {
    await fc.assert(
      fc.asyncProperty(sessions, fc.nat(), continuations, async (commands, pick, altCommands) => {
        const source = await freshStore()
        const parent = drive(commands, false)
        value(await source.save(parent.engine, { id: 'parent' }))
        const forked = forkSession(parent.engine, { position: pick % (commands.length + 1) })
        if (!forked.ok) throw new Error(forked.failure.code)
        const alt = forked.alternative
        drive(altCommands, false, alt.engine, project(alt.state))
        value(await source.save(alt, { id: 'alt', parentRecordId: 'parent' }))

        const target = await freshStore()
        value(await target.importRecords(serializeExport(value(await source.exportRecords()))))
        const loadedParent = value(await target.load('parent'))
        expect(loadedParent.engine!.log).toEqual(parent.engine.log)
        const loadedAlt = value(await target.load('alt'))
        expect(loadedAlt.provenance).toBe('VERIFIED')
        expect(loadedAlt.alternative!.log).toEqual(alt.log)
        expect(loadedAlt.alternative!.lineage).toEqual(alt.lineage)
        source.close()
        target.close()
      }),
      { numRuns: 30 },
    )
  }, 60_000)
})
