# NavTrace Session Persistence, Import and Export

Status: Phase 7A. Local IndexedDB persistence only: no frontend, automatic saving, backend, sync or authentication. Code is in `src/storage/` (`sessionStore.ts`, `records.ts`, `exchange.ts`) and `src/types/storage.ts`.

## Architecture

```
NavigationEngine / AlternativeSession ──capture + verify──► StoredSessionRecord ──IndexedDB (idb)──► sessions + metadata
                         ▲                                                                                   │
                         └── resumeRecovered / openAlternativeSession ◄── diagnoseSession ◄── structural check ┘
```

- **All IndexedDB code is in `src/storage/sessionStore.ts`.** The engines (`src/engine`) never touch storage. `records.ts` (record validation and building) and `exchange.ts` (export and import parsing) are pure and storage-free.
- **IDs and clocks stay in the storage layer.**
  - Storage IDs come from the caller or from `generateId` (default `crypto.randomUUID()`).
  - Timestamps come from `now` (default ISO time; `null` disables them).
- **IndexedDB is opened through an injectable `IDBFactory`.** The default is the global `indexedDB`; the database is opened with `factory.open` and idb's `wrap`. idb also needs the IndexedDB interface globals (`IDBRequest`, `IDBTransaction`, …), which every browser provides. Under Node, tests install them with `fake-indexeddb/auto`.
- **Expensive work happens outside transactions.** Capture, replay verification, recovery diagnosis and import verification all run before a transaction starts. Write transactions only re-read what they depend on (revision, existence) and write; they await nothing but IndexedDB requests.

## Database schema (IndexedDB version 1, database `navtrace`)

| Object store | Key | Value |
|---|---|---|
| `sessions` | `id` | `StoredSessionRecord`: the full record |
| `metadata` | `id` | `StoredSessionMetadata`: a lightweight listing entry, so listing never loads or replays sessions |

A record and its metadata are always written or deleted in **one readwrite transaction over both stores**, so neither exists without the other unless the data was edited outside this API.

- **Newer schema.** If the database was created by a newer schema version, opening fails with `UNSUPPORTED_STORAGE_VERSION`.
- **Other tabs.** On `versionchange` (another tab upgrading), the connection closes itself instead of blocking the upgrade.

## Record format

```jsonc
{
  "format": "navtrace.stored-session",
  "storageVersion": 1,              // this layout only; independent of the nested formats
  "id": "4c1f…",                    // unique storage ID (never a digest or a derived fork id)
  "kind": "NORMAL",                 // or "ALTERNATIVE"
  "label": "Research",              // or null
  "revision": 3,                    // 1 on creation, +1 on every change
  "parentRecordId": null,           // storage ID of the parent record (alternatives), may dangle
  "createdAt": "2026-…", "updatedAt": "2026-…",   // or null
  "recoveredFrom": null,            // set on records saved from an approved recovery
  "session": { /* unchanged navtrace.replay-session v1, from captureSession */ },
  "lineage": null                   // navtrace.fork-lineage v1 for ALTERNATIVE records
}
```

- **Three independent versions.** `storageVersion`, the replay session's `formatVersion`/`semanticsVersion` and the lineage `version` are versioned separately.
- **Replay format unchanged.** The replay-session format is unchanged; an alternative's lineage sits next to it in the record.
- **Records are untrusted on read.** `checkStoredRecord` enforces exact property sets (unexpected properties are rejected), types, versions, ID and label rules, the event limit, and lineage validity and consistency (`lineage.forkStateDigest` must equal `session.initialStateDigest`).
- **Session content is verified by replay**, not by the structural check.

## API

```ts
import { openSessionStore } from './storage/sessionStore'
import { serializeExport } from './storage/exchange'

const opened = await openSessionStore()                 // { ok: true, value: store } | { ok: false, error }
if (!opened.ok) throw new Error(opened.error.code)     // e.g. STORAGE_UNAVAILABLE, UNSUPPORTED_STORAGE_VERSION
const store = opened.value

await store.save(engine, { label: 'Research' })                          // new record, revision 1
await store.save(alternative, { label: 'What if', parentRecordId: id })  // alternative with parent reference
await store.update(id, engine, { expectedRevision: 1 })                  // same session, more events
await store.replace(id, otherEngine, { expectedRevision: 2 })            // explicit, destructive overwrite
await store.rename(id, 'New name', { expectedRevision: 3 })
await store.list()                                                       // metadata only, no replay
await store.exists(id)
await store.getRecord(id)                                                // checked, independent copy
const loaded = await store.load(id)                                      // see below
await store.delete(id, { expectedRevision: 4 })                          // no cascade

const doc = await store.exportRecords()                                  // all, or exportRecords([ids])
const json = doc.ok ? serializeExport(doc.value) : ''
await store.importRecords(json)                                          // or { idPolicy: 'GENERATE' }
```

Every operation returns `StorageResult<T>` = `{ ok: true, value } | { ok: false, error: { code, message, recordId?, details? } }`. Error codes cover:

- missing records: `NOT_FOUND`;
- invalid input: `INVALID_ID`, `INVALID_LABEL`, `INVALID_OPTIONS`;
- conflicts: `ALREADY_EXISTS`, `REVISION_CONFLICT`, `UNRELATED_SESSION`;
- damaged or unsupported data: `INVALID_RECORD`, `UNSUPPORTED_RECORD_VERSION`, `UNSUPPORTED_STORAGE_VERSION`;
- storage failures: `QUOTA_EXCEEDED`, `TRANSACTION_FAILED`, `STORAGE_FAILURE`, `STORAGE_UNAVAILABLE`;
- import: `INVALID_JSON`, `INPUT_TOO_LARGE`, `LIMIT_EXCEEDED`, `INVALID_DOCUMENT`, `UNSUPPORTED_EXPORT_VERSION`, `DUPLICATE_ID`, `IMPORT_CONFLICT`, `SESSION_UNVERIFIED`;
- lineage and recovery: `PARENT_NOT_FOUND`, `NOT_PARTIAL`, `APPROVAL_REQUIRED`, `APPROVAL_MISMATCH`.

## Save and load lifecycle

**Saving** (`save`, `update`, `replace`):

1. Capture with `captureSession` (normal) or `alternative.capture()` (alternatives).
2. Verify the capture by replay.
3. Take an independent JSON copy. The live engine is only read: its state, log and counters are unchanged, and no frozen internal objects are stored.
4. Write the record and its metadata atomically.

**Loading** (`load(id, { currentState? })`):

1. Read the record (and, for alternatives, the parent record) in one read-only transaction.
2. Check the record's structure. A damaged record gives `INVALID_RECORD` or `UNSUPPORTED_RECORD_VERSION` and is left untouched.
3. Run `diagnoseSession` (via `openAlternativeSession` for alternatives).
4. `HEALTHY` and `FULLY_RECOVERED` (the latter only when a damaged `currentState` snapshot was supplied) give a live `engine` or `alternative`. It is rebuilt through `dispatch`, so it keeps the original initial state, every event with its `seq` and digest chain, and all counters. The next command gets `seq = eventCount + 1`.
5. `PARTIAL_RECOVERY_AVAILABLE` and `UNRECOVERABLE` give **no engine**, only the recovery report. Nothing is resumed, truncated or written.

Current-state snapshots are not persisted: the state is always reconstructed from the verified history.

## Revisions and conflicts

- **`save` never overwrites.** An existing ID gives `ALREADY_EXISTS`.
- **`update` requires `expectedRevision` and a continuation.** The new session must have the same kind and lineage, an identical initial state, and the stored events as an exact prefix (compared by content). Otherwise it fails with `UNRELATED_SESSION`.
- **`replace`** is the explicit way to overwrite a record with a different or recovered session.
- **Revision checks happen twice.** The revision is read and checked before any expensive work, and **re-checked inside the write transaction**. Of two concurrent updates of the same revision, exactly one wins; the other gets `REVISION_CONFLICT`. `rename` and `delete` (optionally) check the revision the same way.
- **Failed writes leave no trace.** Any error inside a write transaction aborts it, so an exception after one store was written (e.g. a quota error on the metadata write) leaves the previous record and metadata intact.

## Alternative sessions and lineage

`load` reports provenance for alternatives:

| Provenance | Meaning |
|---|---|
| `VERIFIED` | The parent record exists, verifies, and its state at the fork position equals the alternative's initial state by content |
| `MISMATCH` | The parent record verifies but does not contain this fork point |
| `PARENT_UNAVAILABLE` | The record has no parent reference, or the parent record was deleted. The lineage is internally valid but unverified; no ancestry is fabricated |
| `PARENT_UNVERIFIABLE` | The parent record is damaged or does not verify |
| `NOT_EVALUATED` | The alternative's own session could not be resumed |

Nested alternatives point to their parent alternative's record, so each level is verified against its own parent.

- **Deleting a parent** never cascades. Children stay loadable and report `PARENT_UNAVAILABLE`. Re-importing the parent under its original ID restores `VERIFIED`.
- **Saving with a `parentRecordId` that does not exist** fails with `PARENT_NOT_FOUND`.

**Comparison ancestry (reviewed in this phase).** `compareSessions` reports `relationship.ancestry`. Identical content of independently created sessions is now `kind: 'EQUIVALENT_CONTENT'` with `ancestry: 'NOT_ESTABLISHED'`, not shared history. Two sessions loaded separately from the same record are such independent sessions. See [WHAT_IF.md](WHAT_IF.md#identifier-scope-and-comparison-rules).

## Corrupted storage and recovery

- **Damaged records are kept** until the caller explicitly runs `replace` or `delete`.
- **Recovered copies are saved separately.** `saveAcceptedRecovery(loaded, { acceptHistoryLoss: true, verifiedPosition }, { id?, label? })` requires the explicit approval of `acceptPartialRecovery`, restating the reviewed position. It saves the verified-prefix continuation as a **new** record with `recoveredFrom: { recordId, revision, status, verifiedPosition, unverifiedEvents }`. The original record is never overwritten.
- **Malformed records that cannot be recovered** give `INVALID_RECORD` or `UNSUPPORTED_RECORD_VERSION` on load, or `UNRECOVERABLE` with the recovery report.

## Export and import

**Export document:** `{ "format": "navtrace.export", "exportVersion": 1, "records": [StoredSessionRecord, …] }`.

- It is an independent, JSON-compatible copy of exactly the stored records: navigation history, lineage, labels, revisions and timestamps.
- It contains no credentials, environment data, settings or runtime references.
- `serializeExport` produces the JSON text. Saving it to a file is left to a future frontend.

**Import** (`importRecords(json, { idPolicy })`). Text is only ever parsed with `JSON.parse`; nothing is evaluated. Everything below happens **before** the write transaction:

1. Size limit.
2. JSON syntax.
3. Exact envelope and record structure (unexpected properties are rejected).
4. Versions.
5. Record-count and event limits.
6. Duplicate IDs within the document.
7. Lineage validity.
8. Full verification of every session (`resumeSession` / `openAlternativeSession`). Partial recovery is never accepted during import (`SESSION_UNVERIFIED`).

Imported sessions are stored in canonical form, re-captured from the verified engines. The write is all-or-nothing:

- `PRESERVE` (default) fails with `IMPORT_CONFLICT` if any ID exists, and writes nothing;
- `GENERATE` assigns new IDs and remaps parent references inside the import. References to records outside the import are kept as-is; provenance is checked by content, so a wrong parent can only yield `MISMATCH`, never a false `VERIFIED`.

Every failure leaves the database unchanged.

**Limits** (`StorageLimits`, configurable per store):

| Limit | Default |
|---|---|
| `maxImportCharacters` | 32 Mi UTF-16 code units, checked before parsing |
| `maxRecordsPerImport` | 500 |
| `maxEventsPerSession` | 100,000 |
| `maxLabelLength` | 200 |

JSON nesting depth is bounded by the record checks (64 levels).

## Privacy and data lifecycle

- **Everything stays on the device.** All data is local; there are no network requests, analytics or telemetry.
- **Only navigation history is stored:** URLs, tabs, history and lineage. No page contents, cookies, passwords or credentials.
- **URLs can be sensitive.** They may contain tokens, search terms or personal data. Treat stored data and exported files accordingly.
- **IndexedDB is not encrypted by this layer** and is not permanent: browsers may evict it under storage pressure, private browsing may discard it, and users can clear it. Quota errors are reported as `QUOTA_EXCEEDED`, and unavailable storage as `STORAGE_UNAVAILABLE`.
- **`delete` is not erasure.** It removes records at the application level; it is not a guarantee of forensic erasure from disk.

## Testing

`fake-indexeddb` (dev dependency, 6.2.8) is an in-memory implementation of the IndexedDB API for Node. It is needed because Vitest runs in Node, which has no IndexedDB; it gives real transaction, abort and versioning semantics. Each test uses its own `IDBFactory`. Tests under fake-indexeddb are **not** browser integration tests, and they do not measure browser storage performance.

| File | Focus |
|---|---|
| `storage.test.ts` (24 tests) | Initialization, unavailable storage, newer schema, reopening; save/load round trip with counters, chain and sequence continuation; generated IDs; listing; duplicate IDs and invalid input; continuation updates; stale revisions; unrelated sessions; explicit replace; concurrent updates; rename and delete with revision checks and no cascade; a **simulated** quota error on the second write of a transaction (previous record intact); error classification; alternatives with verified nested provenance; deleted, missing and mismatched parents; damaged snapshots; a corrupted event log with explicit approval and a separately saved recovery (original preserved); truncated logs; unrecoverable initial states; invalid and unsupported stored records; export/import round trips; import conflicts and GENERATE; 13 malformed, oversized and unsupported import cases, each leaving the database unchanged; no partial recovery on import; isolation |
| `storage.property.test.ts` | Random sessions saved, loaded, continued like the uninterrupted original and updated (40 runs); random parent and alternative pairs exported and imported with lineage and verified provenance (30 runs). Seed 17 sample: sessions median 25 (max 60), continuations median 9 (max 20) |

Simulated failures (made by having the fake store's `put` throw) are labelled as such in the tests.

## Performance (measured under Node with fake-indexeddb; not browser IndexedDB)

Measured in Phase 7A, before the Phase 7B optimizations (median of 3 runs, deterministic command mix). The current before-and-after benchmark is in [PERFORMANCE.md](PERFORMANCE.md):

| Events | Save total | ↳ capture + verify | Load total | ↳ diagnose + rebuild | ↳ read + check | Export | Import total | ↳ parse + verify | Record JSON |
|---|---|---|---|---|---|---|---|---|---|
| 500 | 177 ms | 181 ms | 351 ms | 351 ms | 1 ms | 1 ms | 351 ms | 345 ms | 196 KiB |
| 1,000 | 780 ms | 699 ms | 1,548 ms | 1,554 ms | 2 ms | 3 ms | 1,559 ms | 1,548 ms | 392 KiB |
| 2,000 | 3,193 ms | 3,140 ms | 6,285 ms | 6,286 ms | 4 ms | 6 ms | 6,291 ms | 6,288 ms | 786 KiB |

- **Database work is negligible.** The database and copy share of a save was under about 80 ms; at 500 events the subtraction is within measurement noise (it came out slightly negative).
- **Replay verification dominates.** In Phase 7A, save cost one replay, and load and import cost two each (diagnosis, then the rebuild through `dispatch`).
- **Phase 7B:**
  - load, import and the reopening of alternatives cost one replay, because the engine built during diagnosis is reused;
  - loading an alternative verifies its stored parent once and uses that same verified timeline for the provenance check;
  - repeated saves and updates of the same live engine verify only the new events (`engineTimeline`).

  Imported and stored records are still fully verified every time; no verification result is cached for them.
- **Real browser IndexedDB** will differ, especially for large records and on slow disks.

## Future frontend integration

- **Session picker:** `list()` for the picker (cheap), then `load(id)`. Show `status`, `provenance` and `recovery.report`. Ask for approval only for `PARTIAL_RECOVERY_AVAILABLE`, then call `saveAcceptedRecovery`.
- **Saving:** call `save` and `update` explicitly, for example from a user action or a debounced save. Automatic saving through React hooks is intentionally not implemented here. Keep `metadata.revision` and pass it as `expectedRevision`. On `REVISION_CONFLICT`, reload rather than overwrite.
- **Export and import:** the frontend writes `serializeExport(...)` to a file and reads the file text for `importRecords`. Handle `IMPORT_CONFLICT` by offering `idPolicy: 'GENERATE'`.
