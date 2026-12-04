# NavTrace Engine Architecture

Status: Phase 7B (engine complete; no frontend). Core navigation engine (Phase 1), reliability hardening (Phase 2), branch restoration with a read-only query/graph API (Phase 3), deterministic replay with verified historical inspection (Phase 4, see [REPLAY.md](REPLAY.md)), self-healing recovery (Phase 5, see [RECOVERY.md](RECOVERY.md)), what-if session forking and comparison (Phase 6, see [WHAT_IF.md](WHAT_IF.md)), local IndexedDB persistence with verified import/export (Phase 7A, see [PERSISTENCE.md](PERSISTENCE.md)), and performance optimization with a benchmark suite (Phase 7B, see [PERFORMANCE.md](PERFORMANCE.md)). The API reference for frontend integration is [ENGINE_API.md](ENGINE_API.md). No frontend yet.

## Overview

The engine is pure TypeScript in `src/engine`, `src/types` and `src/utils`. It has no dependency on React, the DOM, timers, randomness, I/O or any runtime library. Given the same initial state and the same command sequence, it always produces the same states and the same event log.

```
command (unknown) ──► NavigationEngine.dispatch ──► applyCommand ──► TransitionResult
                              │                                           │
                              └──────────── EventLog.append ◄─────────────┘
```

| Module | Responsibility |
|---|---|
| `engine/engine.ts` | `createInitialState`, `cloneState`, `parseCommand`, `executeCommand`, `applyCommand` (transaction), `NavigationEngine` (state + log) |
| `engine/validator.ts` | `validateState` (structural invariants), `validateTransition` (per-command rules) |
| `engine/hashMap.ts` | Separate-chaining hash map stored as plain data |
| `engine/stack.ts` | Array-backed LIFO stack operations |
| `engine/tabCycle.ts` | Circular doubly linked list of tabs |
| `engine/history.ts` | VISIT, BACK and FORWARD on one tab's history |
| `engine/branchManager.ts` | Archiving discarded forward history, branch restoration (`restoreBranch`), discarding a closed tab's branches |
| `engine/queries.ts` | Read-only query API: branches, active path, ancestry, navigation graph |
| `engine/replay.ts` | Session capture, verified replay, historical states and graphs, checkpointed `ReplayTimeline`, prefix verification for recovery |
| `engine/recovery.ts` | Diagnosis of sessions and current-state snapshots, complete and partial recovery, verified session resumption |
| `engine/whatIf.ts` | Verified session forking, alternative sessions, fork lineage and provenance, lineage-aware session comparison |
| `storage/sessionStore.ts` | IndexedDB persistence (idb): save, load, update, replace, rename, delete, list, recovery saving, export/import. The only module that touches browser storage |
| `storage/records.ts`, `storage/exchange.ts` | Pure record validation and building, export/import parsing and verification |
| `engine/eventLog.ts` | Append-only audit log, JSON-safe command copies |
| `engine/digest.ts` | Deterministic state checksum |
| `types/*.ts` | State, history, command, event and graph types |
| `benchmarks/workloads.ts`, `benchmarks/suite.ts` (under `src/`), `benchmarks/run.mjs` | Benchmark-only: deterministic workloads, timed operations, Node runner (`npm run bench`). Not part of the engine |
| `utils/helpers.ts`, `utils/constants.ts` | Identifier formatting/parsing, URL normalization, `deepFreeze`, limits |

`src/hooks` and `src/components` are empty placeholders for later phases. The approved landing page (Phase 9A) lives in `src/features/landing/` and the app shell and router in `src/app/`; the landing page does not import the engine (see [LANDING.md](LANDING.md)). The approved workspace (Phase 9B) lives in `src/features/workspace/`. Its screens talk only to the `WorkspaceAdapter` interface, implemented by `engine-bridge/EngineAdapter.ts` over `src/engine` and `src/storage`, with one authoritative engine per open session (see [WORKSPACE.md](WORKSPACE.md)). The dependency runs one way only: the engine never imports UI code.

`NavigationEngine.dispatch` is a thin wrapper around the pure `recordStep(state, { seq, stateDigest, previousEventDigest }, input)`. That function snapshots the input, runs `applyCommand` and builds the event. Replay calls the same function, so it can never diverge from live behaviour.

## Transaction pipeline

`applyCommand(state, input, execute = executeCommand)` never mutates `state` and never throws.

1. **Validate the existing state** with `validateState`, unless it is a *trusted state* (see below). If it has any structural violation, the command is rejected with `CORRUPTED_STATE`. The report says `preState: 'invalid'` and lists the violations. The same (still invalid) state object is returned: rejecting a command never makes a corrupted state look valid.
2. **Parse the command** (`parseCommand`). Malformed input is rejected (`MALFORMED_COMMAND`, `UNKNOWN_COMMAND_TYPE`, `INVALID_URL`, `INVALID_TAB_ID`).
3. **Construct the candidate.** For an untrusted state: `cloneState`, a deep, unfrozen copy sharing nothing. For a trusted state, structural sharing applies:
   - every container a command may modify is copied: the tab map with its nodes and history stacks, the entry map's bucket list, the archive array and the counters;
   - the frozen entries, entry-map buckets and archived branches are shared;
   - the hash map copies a frozen bucket before writing to it (copy-on-write), and an in-place write to a shared frozen record throws, which makes the command `EXECUTION_ERROR`.
4. **Execute** the command on the candidate. The executor may itself reject (`UNKNOWN_TAB`, `CANNOT_CLOSE_LAST_TAB`) or report a no-op. An exception becomes `EXECUTION_ERROR`.
5. **Validate the candidate.** Applied commands get `validateState(candidate)`. If that passes, every applied or no-op command gets `validateTransition(before, candidate, command)`.
6. **Commit or roll back.** If there are violations, the outcome is `INVARIANT_VIOLATION` and the previous state object is kept. A valid no-op keeps the previous state object. A valid applied command commits the candidate after deep-freezing it.
7. **Log.** `NavigationEngine.dispatch` appends one event for every attempt, whatever the outcome.

`execute` is injectable so tests can prove that steps 5 and 6 reject faulty executors (see `engine.test.ts`). Injection does not bypass validation: whatever the executor produces still passes steps 5 and 6.

**Trusted states (Phase 7B).** A module-private `WeakSet` in `engine.ts` records only two kinds of state:
- a state committed in step 6 by the built-in executor;
- the private copy made by `adoptState` (validated after copying).

Both are deep-frozen before they are recorded, so they cannot change afterwards. Only for those exact objects is step 1 skipped: validating them again would always give the same answer. A state that is merely frozen, content-identical, JSON round-tripped, or committed through an injected executor is never trusted and is always fully validated. Step 5 runs for every candidate without exception, so consistency is still verified after every action. `isTrustedState(state)` exposes membership read-only; nothing outside the module can add to the set.

## State and event boundaries

- **Constructor.** `new NavigationEngine()` starts from a fresh frozen initial state. `new NavigationEngine(state)` takes ownership of a *copy*:
  1. It validates the state as given.
  2. It deep-copies the state, keeping only known fields, so no object is shared with the caller.
  3. It validates the copy (the object actually kept).
  4. It deep-freezes the copy.

  The caller's object is never retained, mutated or frozen. If either validation fails, the constructor throws `InvalidStateError`, whose `violations` list explains why. An engine can therefore never hold an invalid state, and there is no way to construct one from a corrupted state. Corrupted-state behaviour is exercised through the pure `applyCommand`, which rejects such states with `CORRUPTED_STATE`.
- **Commands.** `dispatch` first takes a JSON-safe snapshot of its input (`copyCommand`). It then parses and executes that snapshot and logs the same snapshot. The snapshot reads every property exactly once, and an own `__proto__` key stays data. Input that throws while being read becomes `null`, which is rejected as `MALFORMED_COMMAND`. Parsing reads only own properties. The logged command is therefore exactly the executed command, and replaying it (even after a JSON round trip) reproduces the same outcome.
- **Committed data.** Every committed state is deep-frozen, as is every event (command copy, tab IDs, validation report). `engine.log` returns a frozen array snapshot, so callers can neither truncate the log nor see later appends through an array they already hold.

## Two validation layers

**Structural invariants** (`validateState`) must hold for every committed state, however it was reached. They read the hash-map buckets directly into local lookup tables, so a hash-map bug cannot hide an entry from the validator. They never throw; malformed data becomes a `MALFORMED_STATE` violation. The full list is in [DATA_STRUCTURES.md](DATA_STRUCTURES.md#structural-invariants).

**Transition rules** (`validateTransition`) check that a specific command produced exactly the result it should. They re-derive the expected post-state from the pre-state using plain arrays and index arithmetic. They use no linked-list pointers, stack helpers or executor code. The expected and actual results are then compared section by section:

| Code | Meaning |
|---|---|
| `TAB_RING_CHANGED` | Tab order differs from expected (e.g. the wrong tab was closed) |
| `ACTIVE_TAB_INCORRECT` | Wrong tab activated (cycling, closing, switching, opening) |
| `HISTORY_INCORRECT` | The affected tab's back/current/forward is wrong |
| `UNRELATED_TAB_CHANGED` | A tab that the command must not touch was modified |
| `ENTRIES_INCORRECT` | Entries were added, removed or changed incorrectly |
| `ARCHIVE_INCORRECT` | Forward history was not invalidated and archived exactly as required |
| `COUNTERS_INCORRECT` | Identifier counters advanced incorrectly |

For commands that should be no-ops, the expected post-state equals the pre-state. So an executor that claims "no-op" but changed something is rejected too.

The transition rules are a second, independent derivation, but they still live in the same codebase as the engine. The strongest independent check is the test-only reference model (see Testing strategy).

## Event format

Every attempted command produces one frozen `NavigationEvent` (`types/events.ts`):

```ts
{
  seq: 7,                                   // 1-based, contiguous, dispatch order
  commandType: 'VISIT',                     // null if unrecognizable
  command: { type: 'VISIT', url: 'https://a.test/' }, // JSON-safe copy of the raw input
  tabs: { activeBefore: 'tab-2', target: 'tab-2', activeAfter: 'tab-2' },
  outcome: 'applied',                       // 'applied' | 'noop' | 'rejected'
  reason: null,                             // noop or rejection code
  validation: { preState: 'valid', candidate: 'valid', violations: [] },
  stateDigestBefore: '3f1c…',               // 16 hex digits
  stateDigestAfter: '9a02…',
  commandDigest: '51d0…',                   // checksum(command) (Phase 4)
  eventDigest: '77c4…',                     // chained over this event and the previous eventDigest (Phase 4)
}
```

- `target` is the tab the command acted on: the active tab for VISIT/BACK/FORWARD, the new tab for OPEN_TAB, the closed tab for CLOSE_TAB, and the newly active tab for SWITCH/NEXT/PREVIOUS.
- There are no timestamps or random IDs. Event identity is `seq`.
- Replay (Phase 4, [REPLAY.md](REPLAY.md)): start from the session's recorded initial state, re-execute each logged `command` in `seq` order with `recordStep`, and compare every event field. Digests chain twice: each event's `stateDigestBefore` equals the previous `stateDigestAfter`, and each `eventDigest` covers the previous `eventDigest`. Event 1 chains from the initial state digest.
- Logged commands are deep-copied to JSON-safe data. Non-JSON values (functions, `NaN`, class instances) become `null`, and `undefined` properties are dropped.

## Testing strategy

| File | Focus |
|---|---|
| `hashMap.test.ts` | Hash map operations, growth, forced bucket collisions, unusual keys, invalid capacity, corruption detection, and a fast-check comparison against the built-in `Map` |
| `stack.test.ts` | LIFO order, draining (including `undefined` items) |
| `history.test.ts` | VISIT/BACK/FORWARD, empty stacks, URL validation, duplicate URLs, forward invalidation and archiving, tab independence, several branches from one fork, forks that are later archived, cleanup on close |
| `tabCycle.test.ts` | OPEN/CLOSE/SWITCH/NEXT/PREVIOUS, wrap-around, single tab, last tab, ID reuse, invalid IDs |
| `engine.test.ts` | Command validation, transactional rollback, faulty-executor rejection, corrupted input states (including cyclic objects), constructor boundary, immutability of states/log/events, command snapshot and replay consistency (`__proto__`, throwing and unstable getters, inherited properties), digest equivalence, determinism |
| `validator.test.ts` | Each structural invariant on hand-corrupted states (including a parent cycle hidden among archived branches); transition rules on structurally valid but wrong post-states, including wrong restorations |
| `branching.test.ts` | RESTORE_BRANCH: simple, multi-entry, sibling switching, several branches from one fork, nested (archived fork), partial segment consumption, forward entries on the active path, repeated URLs, rejections, closed tabs, isolation of other tabs, deterministic logs |
| `queries.test.ts` | Query API results, the navigation graph (statuses, depths, edges, repeated URLs), detached deep-frozen results |
| `replay.test.ts` | Session capture (default and custom initial state), reconstruction at every position of a script using all nine commands, no-ops, rejections and malformed input, JSON round trip, historical graphs, invalid positions, every session-level and event-level failure code, live-engine isolation, checkpoint creation, selection, bounds, isolation and equivalence |
| `recovery.test.ts` | Healthy diagnosis; complete recovery from eight state faults (including valid-but-wrong); custom initial states; resumption that keeps initial state, events, sequence, chain and counters; refusal of forged, copied, partial and unrecoverable results; partial recovery from event faults at the beginning, middle and end; envelope-only faults; strict replay staying strict; explicit approval; preservation of the damaged record; unrecoverable faults; frozen, deterministic results |
| `recovery.property.test.ts` | Random state faults recovered exactly, with the resumed engine identical to an uninterrupted reference engine for random later commands (100 runs); random event and footer faults yielding exactly the expected verified prefix and an accepted continuation equal to the original log prefix (200 runs); fatal faults always unrecoverable (100 runs); generator sizing check |
| `whatIf.test.ts` | Forking at 0, middle and latest positions from every source kind (including a custom initial state); all nine commands in an alternative; parent and sibling isolation; nested forks; invalid positions and options; unverifiable sources (FULL vs PREFIX); lineage validation and tampering; replay and recovery compatibility (reopen with VERIFIED, UNVERIFIED or mismatched provenance, including a forged but self-consistent lineage); comparison of parent and child, siblings with identical raw IDs, shared post-fork content prefixes, unrelated histories, siblings needing context, equal states with different lineage, two positions of one session; immutability |
| `whatIf.property.test.ts` | Random parents, fork positions and alternative commands. The fork state equals the recorded state; the alternative runs like the independent reference model; the parent is unchanged; comparison is sound (every shared ID denotes identical content on both sides). Siblings stay isolated; nested forks have valid lineage and verifiable provenance (100 runs each) |
| `storage.test.ts` | IndexedDB persistence under fake-indexeddb (24 tests; see [PERSISTENCE.md](PERSISTENCE.md#testing)) |
| `storage.property.test.ts` | Random save/load/continue/update round trips and export/import of random parent and alternative pairs |
| `compatibility.test.ts` | Phase 7B: session records, an alternative record and an export document captured *before* the optimizations (`src/tests/fixtures`, from commit 99a03a0) still replay with the recorded digests, regenerate byte-identical events, resume, answer historical queries, recover partially, reopen and import |
| `optimization.test.ts` | Phase 7B safeguards: trusted-state rules (frozen invalid states, injected executors, candidate validation), structural sharing and copy-on-write isolation, `dispatchIf`, single-pass recovery (independent repeated resumptions, approval), timeline reuse and staleness, checkpoint density, storage reuse |
| `optimization.property.test.ts` | Phase 7B equivalence on long random sessions (up to 250 commands): optimized and conservative paths give identical outcomes, reports, states and digests at every step; the fast digest equals the generic digest; earlier states never change; single-pass recovery equals a public-API rebuild; incremental engine timelines equal one-shot replay |
| `integration.test.ts` | Phase 7B end to end: browse, branch, restore, cycle tabs, inspect history, fork, compare, recover a corrupted snapshot, save, export, reimport, resume and verify the final history |
| `replay.property.test.ts` | Replay versus independently recorded live states at random positions (with and without checkpoints, random intervals, JSON round trip, custom initial states); every single random modification is detected at exactly the modified event; every prefix before the modification still verifies |
| `engine.property.test.ts` | fast-check properties (below) |

Property-based tests (fast-check, random seed per run; on failure fast-check prints the seed and the shrunk counterexample):

- **Reference model** (`support/referenceModel.ts`). It models tabs as an array, each history as an array of entries with a cursor, and branches as array slices, with its *own* ID counters. It shares no code with the engine, and the projection of engine state reads hash-map buckets directly. After every command the test checks:
  - outcome and reason;
  - tab order, active tab, every history, every archived branch (ID, fork, replacement, entries);
  - every entry's parent and all identifier counters;
  - structural validity of applied states;
  - that non-applied commands keep the identical state object.

  The test runs three generators: a navigation-heavy mix (300 runs of up to 200 commands), a tab-churn mix that opens, closes and switches up to 40 tabs (200 runs of up to 300 commands), and long sequences (15 runs of 1,000–2,000 commands).

  **Correction (Phase 4):** before Phase 4 these sequence generators used fast-check's default `size: 'small'`, which caps generated arrays at about 10 elements whatever `maxLength` says. Phases 1–3 therefore actually ran sequences of median 4 and maximum 10 commands, and the "long" test ran about its minimum of 1,000. All command-sequence generators (and the hash-map operation generator) now set `size: 'max'`. Measured with seed 7: median 91 and maximum 200 for `maxLength: 200`. All properties still pass at the larger sizes.
- **Event integrity and replay readiness** (100 runs):
  - the log array and every event are deep-frozen;
  - `seq` is contiguous and digests chain;
  - every earlier state is still frozen and still matches its event's digest after later commands;
  - feeding the logged commands, after a JSON round trip, into a fresh engine reproduces an identical log and state.
- **Corrupted states** (300 runs): a random valid state is corrupted in one of four ways (a link redirected to another or missing tab, a tab deleted from the map, a missing active tab, a missing head). The corruption is always detected, `applyCommand` rejects it with `CORRUPTED_STATE` without changing it, and the constructor throws `InvalidStateError`.

Phase 3 additions to the property tests:

- The reference model implements RESTORE_BRANCH set-wise on its own lists. The new path is the tip's chain of parents; each archived list keeps its off-path entries; the old history's off-path entries become a new branch. The generators add restoration commands that pick real branch IDs from the *model's* archive at run time (mostly the active tab's, sometimes another tab's), plus random and malformed IDs. A sampling test asserts that the generators really produce applied restorations: more than 100 across 20 fixed-seed sequences of 200 commands.
- The navigation graph of every open tab is compared with the model tree (150 runs): node statuses and branches, parent links, depths, edge count, the active path, and deep-frozen results.
- Redirecting any parent link to create an ancestry cycle is always detected (200 runs).

Sensitivity checks: bugs were deliberately introduced one at a time, and the suite caught each one.

- **Phase 1** (three): the wrong neighbour activated on close, the archive order reversed, and forward history dropped instead of archived.
- **Phase 2** (three): the close-tab rule changed identically in *both* the executor and the transition validator (caught only by the reference model, as intended), a stale log snapshot, and executing the raw input instead of the logged snapshot.
- **Phase 3** (four):
  - the displaced branch reusing the restored branch's ID, changed in both executor and validator (15 failures, through the model);
  - a trimmed segment keeping its old fork;
  - Forward not cleared on restore;
  - the ancestry check disabled (caught only by the dedicated hidden-cycle test; the random cycle property also trips the neighbouring-chain checks).
- **Phase 7B** (twelve, against the optimization safeguards): see the table in [AUDIT.md](AUDIT.md#phase-7b-findings).
  - Ten are caught: two of them only after tests were added for the gaps they exposed.
  - Two, the content checks in checkpoint inheritance, survive. They are unreachable through the public API (defence in depth); the evidence, and a test pinning the append-only-log invariant that makes them unreachable, are in AUDIT.md.

## Branch restoration and the navigation graph

`RESTORE_BRANCH` is an ordinary command in the transaction pipeline. It is parsed (`INVALID_BRANCH_ID`), executed on a candidate (`UNKNOWN_BRANCH`, `BRANCH_NOT_IN_ACTIVE_TAB`), then structurally and transition-validated, and committed atomically or rejected with the state unchanged. It is logged in the same event format. Its semantics and examples are in [FEATURES.md](FEATURES.md#branch-restoration).

**No data-model change was needed.** Phase 1 already gives every entry a parent and partitions each tab's entries into the active path and archived segments. Restoration re-splits those chains against the restored path:

- **Executor** (`branchManager.restoreBranch`): cuts each chain at its first entry not on the path, using a position map of the path.
- **Transition validator:** derives the expected result differently, by filtering every chain's entries by path membership and re-forking each remainder at its first entry's parent.
- **Reference model:** has its own list-based version.

All three implement the same specification. A bug shared by the executor and the validator is caught by the model.

Design decisions specific to restoration:

- **Branch identity is the tip.** A partially consumed branch keeps its ID because its tip is unchanged. The restored branch is consumed. The displaced active suffix always gets a *new* ID from the counter, so IDs are never reused and stay deterministic.
- **`replacedByEntryId`** of a re-forked or new segment is the entry that follows its fork on the restored path, which keeps the "replacement is a sibling" invariant true.
- **No no-op case.** An archived branch is never on the active path, so a valid restoration always changes the state.
- **Read API.** The query functions are pure functions over a state (`engine.state`), matching the engine's functional core. They return deep-frozen copies. The graph is a plain node/edge list with deterministic IDs and no layout, ready for a future frontend.

## Design decisions

- **Plain data everywhere.** The hash map, linked list and stacks are made of objects, arrays and ID strings. States can therefore be cloned, deep-frozen, compared with `toEqual`, digested, and later stored in IndexedDB without custom serializers.
- **Clone-validate-commit.** Each command works on a candidate copy. Since Phase 7B, unchanged frozen records are shared between consecutive states (structural sharing), and every modifiable container is still copied, so isolation does not depend on the executor behaving well.
- **Committed states are deep-frozen.** Any later mutation attempt throws, so old state objects remain valid snapshots for future time-machine features.
- **Pure core plus a thin stateful shell.** `applyCommand` is a pure function; `NavigationEngine` only holds the current state and the log.
- **Deterministic IDs.** `tab-N`, `entry-N` and `branch-N` come from monotonically increasing counters stored in the state. They are never reused, even after a tab closes.
- **Environment-independent URL check.** It is syntactic: `scheme:rest`, no whitespace or control characters, at most 2,048 characters. It does not use the platform `URL` parser, so results cannot differ between browsers and Node.
- **Closing the last tab is rejected**, so the state always has an active tab.
- **Closing a tab deletes its entries and archived branches.** The event log still records them. Reopening closed tabs is out of scope.

## Known limitations

- **Replay costs as much as live dispatch**, O(S log S) per event; see [REPLAY.md](REPLAY.md#complexity-measured) for measurements.

- **Branch lookup is a linear scan** of the archive (O(B)). Branch IDs are ascending, so a binary search is possible later.
- **The archive grows with every switch.** Restoration never deletes history, so each sibling switch moves the displaced suffix into a new branch. Branch count is bounded by the number of distinct tips, but IDs grow without bound over a session.

- **Per-command cost is O(state size).** Every command still validates the candidate (structurally and against the transition rules) and digests the whole state, so a session of n commands costs O(n² log n) in the worst case. Phase 7B removed the redundant pre-state validation, most copying and freezing, and the second replay on load, but kept full per-action validation and the existing digest algorithm. See [PERFORMANCE.md](PERFORMANCE.md) for measurements and the remaining bottlenecks.
- **The hash map never shrinks** after deletions.
- **The digest is not a strong hash.** It concatenates two 32-bit FNV-1a passes, which are correlated (their lowest bits are identical functions of the input), so its effective strength is below 64 bits. It is suitable for detecting accidental replay divergence, not for integrity against deliberate tampering. Equal states always give equal digests, regardless of hash-map capacity or object key order. Unequal states can, rarely, collide.
- **Extra properties on commands are ignored**, not rejected.
- **Visiting the current URL is a no-op.** There is no reload semantics.
- **The validator assumes JSON-like data.** Exotic corruptions (getters, proxies, prototype tricks) are reported as `MALFORMED_STATE` at best.
- **Reading `engine.log` copies it.** The first read after each append costs O(L) for L events (a frozen snapshot). A caller that reads the log after every command pays O(L) per command.
- **Unknown extra fields in a supplied state are dropped** by the constructor's copy rather than rejected.
- **Property-based tests use a fresh random seed on each run**, so coverage differs slightly between runs.
