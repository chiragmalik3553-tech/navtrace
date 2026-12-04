# NavTrace Replay and Time Machine Engine

Status: Phase 4. Engine only: there is no UI, persistence, import/export or recovery. Code is in `src/engine/replay.ts` and `src/types/replay.ts`.

## Positions

A session's timeline has positions `0 … N`, where N is the number of audit events:

- **position 0** is the initial state, before any command;
- **position k** is the state after the first k events (events `seq 1 … k`).

Every recorded event counts, including no-ops and rejected or malformed commands; nothing is skipped. Any other position (negative, fractional, > N, non-number) is rejected with `INVALID_POSITION`.

## Initial-state capture

`NavigationEngine` keeps the state it starts from as `engine.initialState` (deep-frozen), with `engine.initialStateDigest`. This happens before any command runs.

- **Default engine:** the fresh one-tab state.
- **`new NavigationEngine(state)`:** the engine's own validated, deep-copied and frozen copy of `state`, including tabs, histories, archived branches and counters. The caller's object is never kept, so mutating it later changes nothing.

The full initial state is stored in the session. Nothing is ever inferred from a checksum.

## Session record

`captureSession(engine)` returns a deep-frozen, JSON-compatible `ReplaySession`:

```jsonc
{
  "format": "navtrace.replay-session",
  "formatVersion": 1,          // record layout
  "semanticsVersion": 1,       // command semantics the events were recorded under
  "initialState": { /* complete BrowserState: tabs hash map, head, active tab, entries, archive, counters */ },
  "initialStateDigest": "3f1c…",
  "eventCount": 25,            // must equal events.length
  "finalEventDigest": "9a02…", // eventDigest of the last event (initialStateDigest if none)
  "events": [ /* NavigationEvent, seq 1 … 25 */ ]
}
```

It survives `JSON.stringify` / `JSON.parse` unchanged.

**Version policy.** A record is replayed only if `format` matches and both `formatVersion` and `semanticsVersion` equal the engine's current values (`REPLAY_FORMAT_VERSION`, `ENGINE_SEMANTICS_VERSION`). Anything else fails with `UNSUPPORTED_VERSION`. Events recorded under different command semantics cannot be verified faithfully, so the engine never tries. `ENGINE_SEMANTICS_VERSION` must be bumped whenever a change alters outcomes or states for the same command.

**Incomplete records.** These are not repaired:

- a missing or mistyped header field gives `INVALID_SESSION`;
- an `eventCount` different from `events.length` gives `INCOMPLETE_SESSION`;
- a last event that does not chain to `finalEventDigest` (events cut off the end) also gives `INCOMPLETE_SESSION`.

### Event integrity fields (new in Phase 4)

Every `NavigationEvent` now also carries:

- `commandDigest`: the checksum of `command`. It lets replay report `COMMAND_MODIFIED` precisely.
- `eventDigest`: a chained checksum over all other event fields plus the previous event's `eventDigest`. The chain starts from the initial state digest for event 1, so editing, inserting, deleting or reordering events breaks it.

## Replay algorithm

Replay never re-implements navigation. `recordStep(state, context, input)` is the one function that applies a command and builds its event. `NavigationEngine.dispatch` calls it live; replay calls it with the recorded command and compares the produced event with the recorded one.

1. **Read the record.** Check the header and versions. Copy the initial state through JSON and validate it with the same constructor policy (`adoptState`), which gives `INVALID_INITIAL_STATE` if it is invalid. Compare its digest with `initialStateDigest` (`INITIAL_DIGEST_MISMATCH`). Check each event's representation:
   - the event must be JSON data with the right field types (`INVALID_EVENT`);
   - the command must already be in the engine's canonical logged form (`UNSUPPORTED_COMMAND_REPRESENTATION`).
2. **For each event k = 1, 2, …**, starting from the verified state at k − 1, check the following in order and stop at the first failure:

| Check | Failure code | `expected` / `actual` |
|---|---|---|
| `seq === k` | `SEQUENCE_MISMATCH` (missing if seq > k; duplicated or out of order if seq < k) | k / recorded seq |
| `checksum(command) === commandDigest` | `COMMAND_MODIFIED` | recorded digest / computed digest |
| `stateDigestBefore` equals the replayed state's digest | `STATE_DIGEST_BEFORE_MISMATCH` | recorded / replayed |
| Re-execute with `recordStep`; compare `commandType` | `COMMAND_TYPE_MISMATCH` | recorded / replayed |
| … `tabs` (active before, target, active after) | `TAB_MISMATCH` | recorded / replayed |
| … `outcome` and `reason` | `OUTCOME_MISMATCH` | recorded / replayed |
| … `validation` (pre-state, candidate, violations) | `VALIDATION_MISMATCH` | recorded / replayed |
| … `stateDigestAfter` | `STATE_DIGEST_AFTER_MISMATCH` | recorded / replayed |
| `eventDigest` equals the re-computed chained digest | `EVENT_DIGEST_MISMATCH` (content matches, but the record was edited or re-sealed) | recorded / replayed |

3. **At position N**, the chain head must equal `finalEventDigest` (`INCOMPLETE_SESSION`).

Content fields are compared directly, as canonical JSON, not only through checksums. A content mismatch lists every differing field in `differences`.

**Structural and transition checks.** Re-execution goes through the full transaction: pre-state validation, structural validation of the candidate and operation-specific transition rules. An event whose state would be invalid can therefore never verify. Replay states, like engine states, are always structurally valid.

**Malformed commands.** Since Phase 2 the engine logs a JSON-safe snapshot of the input (`copyCommand`) and executes exactly that snapshot:

- functions, symbols, `NaN` and class instances become `null`;
- a throwing getter makes the whole command `null`;
- an own `__proto__` key stays data;
- `-0` becomes `0` (new in Phase 4, so live sessions are JSON-exact).

Every logged command therefore replays faithfully, including malformed ones that were rejected (`null` → `MALFORMED_COMMAND`). A *hand-made* record whose command is not in that form, for example nested deeper than the engine logs or containing a function, fails with `UNSUPPORTED_COMMAND_REPRESENTATION` instead of being guessed at.

**Failure behaviour.** Replay stops at the first failure and never repairs anything. The result is:

```ts
{ ok: false, failure: { code, message, position /* failing seq, or null for session-level */,
                        lastVerifiedPosition, expected?, actual?, differences? } }
```

## Timeline and checkpoints

`new ReplayTimeline(session, { checkpointInterval?, maxCheckpoints = 64 })`

The default `checkpointInterval` (Phase 7B) spreads the checkpoint budget over the session: `ceil(eventCount / (maxCheckpoints − 1))`, clamped to 10–100. A 300-event session gets a checkpoint every 10 events; sessions of 6,300 or more events get the previous fixed default of 100. An explicit interval is used as given.

- **Private copy.** The constructor takes a private deep-frozen JSON copy of the session. Later changes to the caller's object cannot reach it, so cached checkpoints can never go stale. A different session means a different timeline instance, so caches are never shared.
- **Creation.** A checkpoint `{ position, state, stateDigest, lineage }` is stored only when this timeline's own verified replay reaches a multiple of `checkpointInterval`, up to `maxCheckpoints` (position 0 included). `lineage` is the event digest at that position.
  - There is no API to insert a checkpoint. A state is never trusted because it is frozen or because its digest matches.
  - When a checkpoint is used, its lineage is checked against the session's event chain.
- **Selection.** A query starts from the nearest verified state at or before the requested position and replays (with verification) only the events after it. `timeline.lastReplay` reports `{ startPosition, eventsReplayed }`.
- **Tip and recent positions (Phase 7B).** Besides the interval checkpoints, a timeline keeps two more kinds of verified state:
  - the furthest position it has verified (the *tip*);
  - the states of its last 4 queried positions.

  These are bounded (at most 5 extra states), are not listed in `checkpointPositions`, and hold only states this timeline verified. Repeating a query or stepping forward from the previous query replays only the events in between.
- **Live engines (Phase 7B).** `engineTimeline(engine)` returns a verified timeline of the engine's current session, cached per engine while its log is unchanged. After the engine dispatches more commands, a new timeline is built.
  - It inherits verified states from the previous one only for the prefix on which both sessions are identical: identical initial state and identical event records, compared by full JSON content, not by digest. By determinism, the same prefix replays to the same states.
  - Only the new events are then replayed.
  - The engine's log is private and append-only, so the prefix is in practice always identical; the content check is defence in depth.
  - `forkSession`, `compareSessions`, `AlternativeSession.verify` and storage saves use it, so repeated forks, comparisons and autosaves of an unchanged or growing engine verify each event only once.
  - Caller-supplied session records are never cached: they are mutable objects, and a cache could go stale.
- **Failures.** No checkpoint is created at or beyond a failing event. Failures are not cached; they are recomputed.
- **Invalidation.** There is none, because the timeline's session copy can never change. To inspect a newer session (for example, after more live commands), capture it again and build a new timeline. The old one stays valid for the old prefix.
- **Memory.** At most `maxCheckpoints` + 5 states.
  - Since Phase 7B, consecutive engine states share unchanged frozen entries, buckets and branches. A checkpoint therefore costs only its own containers: tab nodes, history stacks, the bucket list and changed buckets. It no longer costs a full copy.
  - The denser default interval stores more checkpoints for mid-size sessions. Measured retained memory is in [PERFORMANCE.md](PERFORMANCE.md#memory).
  - Nothing is persisted.

## API

```ts
import { NavigationEngine } from './engine/engine'
import { captureSession, replaySession, verifySession, getInitialState, getStateAt,
         getNavigationGraphAt, ReplayTimeline } from './engine/replay'

const engine = new NavigationEngine()
engine.dispatch({ type: 'VISIT', url: 'https://a.test/' })
engine.dispatch({ type: 'VISIT', url: 'https://b.test/' })
engine.dispatch({ type: 'BACK' })

const session = captureSession(engine)          // frozen, JSON-compatible
const json = JSON.stringify(session)            // e.g. for a later persistence phase

verifySession(JSON.parse(json))                 // { ok: true, position: 3, state, ... }
getInitialState(session)                        // position 0
getStateAt(session, 2)                          // state after VISIT b.test
getNavigationGraphAt(session, 2, 'tab-1')       // { ok: true, position: 2, graph }

// Time-machine style scrubbing: reuse one timeline so checkpoints are reused.
const timeline = new ReplayTimeline(session, { checkpointInterval: 50 })
for (let p = 0; p <= timeline.length; p++) {
  const result = timeline.stateAt(p)
  if (!result.ok) { console.error(result.failure); break }   // first failing event, expected vs actual
  // result.state is deep-frozen: read it, or pass it to the query API (getActivePath, getTabBranches, …)
}
```

| Function / member | Purpose |
|---|---|
| `captureSession(engine)` | Session record of the live engine so far |
| `replaySession(session)`, `verifySession(session)` | Verify all events and the footer; return the final state |
| `getInitialState(session)` | Validated initial state (position 0) |
| `getStateAt(session, position)` | Verified state at `position` (verifies only that prefix) |
| `getNavigationGraphAt(session, position, tabId?)` | Historical navigation graph; `graph: null` if the tab did not exist then |
| `ReplayTimeline#stateAt / graphAt / verify` | The same, with checkpoints |
| `ReplayTimeline#length / sessionId / checkpointPositions / lastReplay` | Introspection |
| `verifySessionPrefix(session)` (Phase 5) | The longest verifiable prefix, with event and footer failures reported separately. Used by recovery; strict replay is unchanged |

The one-shot functions build a throwaway timeline (no cache), so each call replays from position 0.

## Immutability guarantees

- Sessions from `captureSession`, every replay result (states, failures, graphs) and checkpoint state are deep-frozen.
- `captureSession` shares only frozen objects with the engine.
- Timelines copy their input.
- Replay never touches a live engine: it does not change its state, log, counters or active tab, and does not append events. A test confirms that the live engine's next event is numbered as if no replay had happened.

## Complexity (measured)

Replaying one event costs the same as dispatching it live: O(S log S) for state size S (clone, structural validation of pre-state and candidate, transition validation, freeze, digest). Verification adds O(size of the event) for canonical comparisons. **Replaying N events is therefore O(N · S log S), not O(N),** and S grows with N, so in the worst case it is O(N² log N).

Measured on one development machine (Node 26, single run, deterministic command mix with ~3% restorations; indicative only):

| Events | Entries at end | Live recording | Full verified replay | Per event | Timeline build (verify, interval N/20) | Random query with checkpoints | Random query without |
|---|---|---|---|---|---|---|---|
| 500 | 308 | 201 ms | 184 ms | 0.37 ms | 178 ms | 4.5 ms | 67 ms |
| 1,000 | 614 | 679 ms | 688 ms | 0.69 ms | 690 ms | 18 ms | 260 ms |
| 2,000 | 1,226 | 3.1 s | 3.1 s | 1.57 ms | 3.2 s | 82 ms | 1,161 ms |

- **Building checkpoints** costs one full verified replay; storing them is free, because the states already exist.
- **A checkpointed query** costs at most `interval − 1` events of replay from the nearest checkpoint.
- **A one-shot query** costs replay from position 0.

## Checksum limitations

Every digest (state, command, event chain) uses the same non-cryptographic checksum: two correlated 32-bit FNV-1a passes, effectively less than 64 bits.

- **What a matching digest means:** the record is consistent with what replay produced, for accidental corruption and casual edits.
- **What it does not prove:** security, authenticity or collision-free equality.
- **Forgery:** anyone who can edit a session can recompute every digest. Replay still catches any *semantic* change, because it re-executes every command and compares the results directly. It cannot catch a forger who rewrites the commands *and* re-seals every later event consistently: that forged session is, by construction, a valid session of different commands.

## Known limitations

- Replay is O(N · S log S). Phase 7B reduced the constant factors several-fold (see [PERFORMANCE.md](PERFORMANCE.md)), but long single-tab sessions still take over a second at 2,000 events under Node.
- The checkpoint cache is bounded by count, not bytes. When full, it keeps the earliest interval checkpoints and does not evict them, and it is in memory only. With the default interval this only matters beyond about 6,300 events; the tip and recent states still help there.
- Sessions from other format or semantics versions are rejected, not migrated.
- Verification is sequential: the first failure stops it, and later events are not checked.
- Session-level checks (`eventCount`, `finalEventDigest`) only guard against truncation. Like everything else, they are editable.

## Recovery (Phase 5)

Recovery is implemented on top of this module; see [RECOVERY.md](RECOVERY.md). Resumption keeps the original session (initial state, events, sequence and digest chain) instead of starting a new session from the recovered state. Since Phase 7B, prefix verification (`verifySessionPrefix`) replays by dispatching each recorded command into a fresh engine with `NavigationEngine.dispatchIf`, committing a step only when its event matches. Recovery hands out that engine once, so resuming no longer replays a second time.

## What-if sessions (Phase 6)

Alternative sessions are ordinary replay sessions with their own event 0 (the fork state); see [WHAT_IF.md](WHAT_IF.md). `forkSession` accepts a `ReplayTimeline` and reuses its verified checkpoints. The replay-session format is unchanged: lineage travels next to the session in an alternative-session record.
