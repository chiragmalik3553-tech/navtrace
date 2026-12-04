# NavTrace Engine API (frontend integration reference)

This is a practical reference for the engine's public API, written for future frontend integration. No frontend, hook or worker exists yet. Everything below is plain TypeScript with no React or DOM dependency, except `src/storage`, which needs the browser's IndexedDB.

Import paths are relative to `src/`. Timings quoted here come from the Node benchmarks in [PERFORMANCE.md](PERFORMANCE.md); browser timings will differ.

## Contents

- [Engine initialization](#engine-initialization)
- [Navigation commands](#navigation-commands)
- [Read-only state access and ownership](#read-only-state-access-and-ownership)
- [Tab and history queries](#tab-and-history-queries)
- [Branch restoration](#branch-restoration)
- [Navigation graph data](#navigation-graph-data)
- [Timeline and replay](#timeline-and-replay)
- [Recovery diagnosis and resumption](#recovery-diagnosis-and-resumption)
- [Alternative sessions: forking and comparison](#alternative-sessions-forking-and-comparison)
- [Session storage](#session-storage)
- [Import and export](#import-and-export)
- [Error and result types](#error-and-result-types)
- [Known expensive operations and main-thread guidance](#known-expensive-operations-and-main-thread-guidance)

## Engine initialization

```ts
import { NavigationEngine, InvalidStateError } from './engine/engine'

const engine = new NavigationEngine()          // one tab (tab-1) on about:blank (entry-1)
const copy = new NavigationEngine(someState)   // validated private copy; throws InvalidStateError if invalid
```

- An engine never holds an invalid state. A supplied state is validated, copied (only known fields) and frozen; the caller's object is never retained or frozen.
- To continue a *saved* session (keeping its history, sequence numbers and digests), do not construct an engine from its state. Use `resumeSession`, `SessionStore.load` or `acceptPartialRecovery` (below).

## Navigation commands

`engine.dispatch(command)` accepts any value and returns the frozen audit event. It never throws for bad input.

| Command | Effect | No-op reason | Rejection reasons |
|---|---|---|---|
| `{ type: 'VISIT', url }` | New entry in the active tab; forward history is archived as a branch | `SAME_URL_AS_CURRENT` | `INVALID_URL` |
| `{ type: 'BACK' }` / `{ type: 'FORWARD' }` | Move within the active tab's history | `BACK_STACK_EMPTY` / `FORWARD_STACK_EMPTY` | |
| `{ type: 'OPEN_TAB', url? }` | New tab at the end of the ring, activated (default `about:blank`) | | `INVALID_URL` |
| `{ type: 'CLOSE_TAB', tabId? }` | Close a tab (default: active); deletes its entries and branches | | `INVALID_TAB_ID`, `UNKNOWN_TAB`, `CANNOT_CLOSE_LAST_TAB` |
| `{ type: 'SWITCH_TAB', tabId }` | Activate a tab | `TAB_ALREADY_ACTIVE` | `INVALID_TAB_ID`, `UNKNOWN_TAB` |
| `{ type: 'NEXT_TAB' }` / `{ type: 'PREVIOUS_TAB' }` | Circular tab cycling | `SINGLE_TAB_CYCLE` | |
| `{ type: 'RESTORE_BRANCH', branchId }` | Make an archived branch of the active tab the active path | | `INVALID_BRANCH_ID`, `UNKNOWN_BRANCH`, `BRANCH_NOT_IN_ACTIVE_TAB` |

Any command can also be rejected with `MALFORMED_COMMAND`, `UNKNOWN_COMMAND_TYPE`, `INVARIANT_VIOLATION` (the candidate state failed validation; this indicates an engine defect) or `EXECUTION_ERROR`.

```ts
const event = engine.dispatch({ type: 'VISIT', url: 'https://example.com/' })
if (event.outcome === 'rejected') showError(event.reason)   // e.g. 'INVALID_URL'
if (event.outcome === 'noop') hint(event.reason)            // e.g. 'SAME_URL_AS_CURRENT'
```

Every dispatch, whatever its outcome, appends exactly one event to `engine.log` (`seq` 1, 2, 3, …). Every committed state is validated structurally and against the command's transition rules before it is committed.

## Read-only state access and ownership

| Property | Type | Notes |
|---|---|---|
| `engine.state` | `BrowserState` | Current state, deep-frozen. Replaced by a new object after each applied command; unchanged object after a no-op or rejection |
| `engine.initialState`, `engine.initialStateDigest` | | Event 0 of the session |
| `engine.log` | `readonly NavigationEvent[]` | Frozen snapshot array; rebuilt (O(L)) on the first read after each append |

- **Everything the engine returns is deep-frozen**: states, events, query results, replay results and recovery results. Attempts to modify them throw in strict mode.
- **Old states stay valid snapshots forever.** Consecutive states share unchanged, frozen records (structural sharing), so holding many states is cheap, and none of them can change.
- **State identity is a cheap change signal**: `engine.state !== previous` means an applied command changed it. A frontend can use the state object as a memoization key.
- `BrowserState` is plain data, but its tabs and entries live in a custom hash map (`state.tabs.buckets`). Read it through the query API below rather than through the buckets.

## Tab and history queries

`src/engine/queries.ts`. Pure functions over a state; each returns a fresh, deep-frozen result, or `null` for an unknown ID.

```ts
import { getActivePath, getAncestry, getTabBranches, getBranch, getBranchEntries, getBranchForkEntry } from './engine/queries'

const path = getActivePath(engine.state)              // { tabId, entries: EntryInfo[], currentIndex } (root first, incl. forward)
const currentUrl = path!.entries[path!.currentIndex]!.url
const canGoBack = path!.currentIndex > 0
const canGoForward = path!.currentIndex < path!.entries.length - 1
const branches = getTabBranches(engine.state, 'tab-1')   // BranchInfo[] in creation order
const ancestry = getAncestry(engine.state, 'entry-7')    // root … entry-7
```

Tab order for a tab strip: start at `state.headTabId` and follow `nextId` through the tab nodes. The active tab is `state.activeTabId`.

## Branch restoration

An archived branch is forward history that a new visit replaced. `getTabBranches` lists them per tab; each `BranchInfo` has `id`, `forkEntryId`, `replacedByEntryId`, `entryIds` and `tipEntryId`.

```ts
const [branch] = getTabBranches(engine.state, engine.state.activeTabId)!
if (branch) engine.dispatch({ type: 'RESTORE_BRANCH', branchId: branch.id })
```

Restoration never deletes history: the displaced part of the current path becomes a new branch. Only branches of the *active* tab can be restored. The semantics are in [FEATURES.md](FEATURES.md#branch-restoration).

## Navigation graph data

```ts
import { getNavigationGraph } from './engine/queries'

const graph = getNavigationGraph(engine.state, tabId)
// { tabId, rootId, currentId, nodes: GraphNode[], edges: GraphEdge[] }
// GraphNode: { id, url, tabId, parentId, status: 'back' | 'current' | 'forward' | 'archived', branchId, depth }
// GraphEdge: { id: 'entry-1->entry-2', from, to }
```

The graph covers one tab: every live and archived entry as a node and every parent link as an edge. Node and edge IDs are deterministic, so they can serve directly as React Flow node and edge IDs. There is no layout: `depth` gives the tree level, and positions are up to the frontend. Repeated URLs are separate nodes.

## Timeline and replay

`src/engine/replay.ts`. A *session* (`ReplaySession`, format `navtrace.replay-session` v1) is the initial state plus every event. Replay re-executes each event with the same code that dispatch uses and verifies it field by field.

```ts
import { captureSession, replaySession, ReplayTimeline, getNavigationGraphAt } from './engine/replay'

const session = captureSession(engine)          // frozen, JSON-compatible; shares only frozen objects
const result = replaySession(session)           // { ok: true, state, stateDigest, eventDigest, … } | { ok: false, failure }

// Time-machine scrubbing: keep ONE timeline per session and query it repeatedly.
const timeline = new ReplayTimeline(session)    // default checkpoints: spread over the session (every 10-100 events)
const at = timeline.stateAt(42)                 // verified state after 42 events
const graphAt = timeline.graphAt(42, 'tab-1')
```

- Positions run from 0 (initial state) to `eventCount`.
- A `ReplayTimeline` keeps verified checkpoints, the furthest verified position and the last 4 queried positions. Repeated or neighbouring queries replay only a few events. Reuse one instance for a slider; never create one per query.
- For a live engine, `engineTimeline(engine)` returns a cached verified timeline. It stays valid while the engine is unchanged, and after more commands it verifies only the new events.
- Failure codes (`ReplayFailure.code`) include `INVALID_SESSION`, `UNSUPPORTED_VERSION`, `INVALID_INITIAL_STATE`, `INITIAL_DIGEST_MISMATCH`, `SEQUENCE_MISMATCH`, `COMMAND_MODIFIED`, `OUTCOME_MISMATCH`, `STATE_DIGEST_AFTER_MISMATCH`, `EVENT_DIGEST_MISMATCH`, `INCOMPLETE_SESSION` and `INVALID_POSITION`; see [REPLAY.md](REPLAY.md).

## Recovery diagnosis and resumption

`src/engine/recovery.ts`; details in [RECOVERY.md](RECOVERY.md).

```ts
import { diagnoseSession, resumeRecovered, resumeSession, acceptPartialRecovery } from './engine/recovery'

const resumed = resumeSession(savedSession)       // healthy sessions only
if (resumed.ok) useEngine(resumed.engine)

const result = diagnoseSession(savedSession, { currentState: maybeCorruptState })
switch (result.status) {
  case 'HEALTHY':
  case 'FULLY_RECOVERED':                        // the snapshot was wrong; history rebuilds the true state
    useEngine(resumeRecovered(result)); break
  case 'PARTIAL_RECOVERY_AVAILABLE':             // show result.report and ask the user first
    if (await userApproves(result.report)) {
      const { engine } = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: result.verifiedPosition })
      useEngine(engine)
    }
    break
  case 'UNRECOVERABLE':
    showReport(result.report)
}
```

- `result.report` explains the outcome in user-presentable sentences (`decisions`, `limitations`) and in structured fields.
- Partial recovery always needs the explicit approval object; nothing is accepted automatically.
- Only results returned by `diagnoseSession` can be resumed. Misuse throws `RecoveryError` (`NOT_A_RECOVERY_RESULT`, `APPROVAL_REQUIRED`, `APPROVAL_MISMATCH`, `NOT_PARTIAL`, `UNRECOVERABLE`).
- The first resumption of a result reuses the engine built during diagnosis (no second replay). Each later resumption replays again and returns another independent engine.

## Alternative sessions: forking and comparison

`src/engine/whatIf.ts`; details in [WHAT_IF.md](WHAT_IF.md).

```ts
import { forkSession, compareSessions, openAlternativeSession } from './engine/whatIf'

const forked = forkSession(engine, { position: 30, label: 'What if I had searched instead?' })
if (forked.ok) {
  const alt = forked.alternative                 // AlternativeSession: own engine, own log, frozen lineage
  alt.dispatch({ type: 'VISIT', url: 'https://search.example/?q=x' })
  const compared = compareSessions(engine, alt)
  if (compared.ok) render(compared.comparison)   // relationship, tabs, entries, branches, graph, currentUrls
}
```

- Sources for forking and comparison are an engine, an `AlternativeSession`, a `ReplayTimeline` or a session / alternative-session record.
- Comparison results scope identifiers as `shared`, `left` or `right`. Key UI elements on `` `${scope}:${id}` ``, never on raw IDs across sides.
- `relationship.ancestry` distinguishes real shared ancestry (`SAME_SOURCE`, `VERIFIED_LINEAGE`, `CLAIMED_COMMON_FORK`) from merely equivalent content (`NOT_ESTABLISHED`, with `kind: 'EQUIVALENT_CONTENT'`).

## Session storage

`src/storage/sessionStore.ts` (IndexedDB through `idb`); details in [PERSISTENCE.md](PERSISTENCE.md).

```ts
import { openSessionStore } from './storage/sessionStore'

const opened = await openSessionStore()                    // STORAGE_UNAVAILABLE without IndexedDB
if (!opened.ok) return showStorageError(opened.error)
const store = opened.value

const saved = await store.save(engine, { label: 'Research' })            // new record, revision 1
await store.update(saved.value!.id, engine, { expectedRevision: 1 })      // continuation only; else UNRELATED_SESSION
const list = await store.list()                                          // metadata only, no replay
const loaded = await store.load(id)                                      // LoadedSession
if (loaded.ok && loaded.value.engine) useEngine(loaded.value.engine)
```

- `LoadedSession` has `status`, `recovery`, `engine` (normal records), `alternative` (alternative records), `lineage` and `provenance` (`VERIFIED`, `MISMATCH`, `PARENT_UNAVAILABLE`, `PARENT_UNVERIFIABLE`, `NOT_EVALUATED`, `NOT_APPLICABLE`).
- Updates carry an `expectedRevision`. A concurrent change, for example from another browser tab, yields `REVISION_CONFLICT`: reload and decide instead of retrying blindly.
- A damaged record is never changed automatically. `load` returns its recovery report. `saveAcceptedRecovery(loaded, approval)` stores an approved partial recovery as a *new* record; `replace` and `delete` are explicit.
- Autosave pattern: call `update` with the record's current revision after a batch of commands. Repeated saves of the same live engine verify only the new events.

## Import and export

```ts
import { serializeExport } from './storage/exchange'

const exported = await store.exportRecords()                  // all records, or exportRecords([id, …])
const json = serializeExport(exported.value!)                  // hand to a download link
const imported = await store.importRecords(text, { idPolicy: 'GENERATE' })   // or 'PRESERVE' (default)
```

Imports are parsed with `JSON.parse` only, size- and count-limited, structurally checked and fully replay-verified before an all-or-nothing write. Any failure leaves the database unchanged. Exported files contain URLs, which may be sensitive.

## Error and result types

| API family | Shape |
|---|---|
| `dispatch` | Always returns a `NavigationEvent`; inspect `outcome` (`applied`, `noop`, `rejected`) and `reason` |
| Replay | `ReplayResult = { ok: true, … } \| { ok: false, failure: ReplayFailure }` (never throws for bad input) |
| Recovery | `diagnoseSession` returns `RecoveryResult`; misuse of resume/accept throws `RecoveryError` with a `code` |
| What-if | `ForkResult`, `CompareResult`, `OpenAlternativeResult`: `{ ok: true, … } \| { ok: false, … }` |
| Storage | `Promise<StorageResult<T>> = { ok: true, value } \| { ok: false, error: { code, message, recordId?, details? } }` |
| Constructor | `new NavigationEngine(state)` throws `InvalidStateError` (`violations`) |

Storage error codes include `STORAGE_UNAVAILABLE`, `NOT_FOUND`, `ALREADY_EXISTS`, `REVISION_CONFLICT`, `UNRELATED_SESSION`, `SESSION_UNVERIFIED`, `QUOTA_EXCEEDED`, `INVALID_JSON`, `INPUT_TOO_LARGE`, `IMPORT_CONFLICT`, `APPROVAL_REQUIRED` and `APPROVAL_MISMATCH`; the full list is `StorageErrorCode` in `types/storage.ts`.

Checksums (`stateDigest`, `eventDigest`) are non-cryptographic consistency checks, not proof of authenticity.

## Known expensive operations and main-thread guidance

All engine operations are synchronous. The costs below are medians from the Node benchmark (Apple M5, after Phase 7B); a browser main thread, especially on a slower device, will be slower.

| Operation | Cost model | ≈ at 500 / 2,000 events (mixed workload) |
|---|---|---|
| `dispatch` (one command) | O(state size) | ≈0.1 ms on average (mixed); up to ≈1 ms with 1,000+ entries in one tab |
| `replaySession`, `verifySession`, `diagnoseSession`, `resumeSession` | One verified replay: O(events × state size) | ~40 ms / ~0.25 s; ~1.3 s at 2,000 events for a single tab with a deep history |
| `new ReplayTimeline(s).stateAt(p)` (first query) | Replay up to `p` | proportional to `p` |
| Later `timeline.stateAt(p)` | Replay from the nearest verified state | ≈0.4 ms / ≈2 ms per query |
| `forkSession` / `compareSessions` on a live engine | One verified replay the first time, then cached per unchanged engine | first: like replay; repeated: < 1 ms |
| `SessionStore.save` / `load` / `importRecords` | One verified replay per session (import verifies every record) | like replay, plus negligible IndexedDB time under fake-indexeddb |
| `SessionStore.update` (autosave) | Verifies only the commands since the last save of the same engine | ≈7 ms / ≈26 ms after 10 new commands (includes O(events) record copying) |
| Graph and branch queries | O(tab entries log entries) | < 1 ms |
| `engine.log` read after an append | O(events) copy | sub-millisecond at thousands of events |

Integration recommendations (not implemented here):

- **Keep `dispatch` on the main thread.** It is fast, and the UI needs its result immediately.
- **Move replay-heavy work off the main thread** once sessions reach many hundreds of events: loading, importing, recovery, the first fork or comparison, and full verification. Use a Web Worker that owns its own engine or store and posts back plain data (sessions and records are JSON-compatible). Engines and timelines cannot be transferred between threads; rebuild them from session data.
- **Or yield between steps:** show a loading state, await the storage call, and avoid running several verifications in the same frame.
- **Debounce autosave**, for example after a short idle period, and always pass the current revision.
- **Create one `ReplayTimeline` per session view** and reuse it for scrubbing; never build one per slider movement.
- **Memoize derived views** (paths, graphs) on the state object identity.
