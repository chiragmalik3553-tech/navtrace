# NavTrace Engine Architecture

Status: Phase 1 (core navigation engine). No frontend, persistence, replay, recovery, branch restoration or what-if navigation yet.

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
| `engine/branchManager.ts` | Archiving discarded forward history, discarding a closed tab's branches |
| `engine/eventLog.ts` | Append-only audit log, JSON-safe command copies |
| `engine/digest.ts` | Deterministic state checksum |
| `types/*.ts` | State, history, command and event types |
| `utils/helpers.ts`, `utils/constants.ts` | Identifier formatting/parsing, URL normalization, `deepFreeze`, limits |

`engine/replay.ts`, `engine/recovery.ts`, `storage/sessionStore.ts`, `src/hooks` and `src/components` are empty placeholders for later phases.

## Transaction pipeline

`applyCommand(state, input, execute = executeCommand)` never mutates `state` and never throws.

1. **Validate the existing state** with `validateState`. If it has any structural violation, the command is rejected with `CORRUPTED_STATE`. The report says `preState: 'invalid'` and lists the violations. The same (still invalid) state object is returned: rejecting a command never makes a corrupted state look valid.
2. **Parse the command** (`parseCommand`). Malformed input is rejected (`MALFORMED_COMMAND`, `UNKNOWN_COMMAND_TYPE`, `INVALID_URL`, `INVALID_TAB_ID`).
3. **Construct the candidate** with `cloneState`, a deep, unfrozen copy.
4. **Execute** the command on the candidate. The executor may itself reject (`UNKNOWN_TAB`, `CANNOT_CLOSE_LAST_TAB`) or report a no-op. An exception becomes `EXECUTION_ERROR`.
5. **Validate the candidate.** Applied commands get `validateState(candidate)`. If that passes, every applied or no-op command gets `validateTransition(before, candidate, command)`.
6. **Commit or roll back.** If there are violations, the outcome is `INVARIANT_VIOLATION` and the previous state object is kept. A valid no-op keeps the previous state object. A valid applied command commits the candidate after deep-freezing it.
7. **Log.** `NavigationEngine.dispatch` appends one event for every attempt, whatever the outcome.

`execute` is injectable so tests can prove that steps 5 and 6 reject faulty executors (see `engine.test.ts`). Injection does not bypass validation: whatever the executor produces still passes steps 5 and 6.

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
}
```

- `target` is the tab the command acted on: the active tab for VISIT/BACK/FORWARD, the new tab for OPEN_TAB, the closed tab for CLOSE_TAB, and the newly active tab for SWITCH/NEXT/PREVIOUS.
- There are no timestamps or random IDs. Event identity is `seq`.
- Replay design: start from the same initial state, dispatch each logged `command` in `seq` order, and compare each event's `stateDigestAfter`. Digests chain: each event's `stateDigestBefore` equals the previous event's `stateDigestAfter`. Replay itself is a later phase.
- Logged commands are deep-copied to JSON-safe data. Non-JSON values (functions, `NaN`, class instances) become `null`, and `undefined` properties are dropped.

## Testing strategy

| File | Focus |
|---|---|
| `hashMap.test.ts` | Hash map operations, growth, forced bucket collisions, unusual keys, invalid capacity, corruption detection, and a fast-check comparison against the built-in `Map` |
| `stack.test.ts` | LIFO order, draining (including `undefined` items) |
| `history.test.ts` | VISIT/BACK/FORWARD, empty stacks, URL validation, duplicate URLs, forward invalidation and archiving, tab independence, several branches from one fork, forks that are later archived, cleanup on close |
| `tabCycle.test.ts` | OPEN/CLOSE/SWITCH/NEXT/PREVIOUS, wrap-around, single tab, last tab, ID reuse, invalid IDs |
| `engine.test.ts` | Command validation, transactional rollback, faulty-executor rejection, corrupted input states (including cyclic objects), constructor boundary, immutability of states/log/events, command snapshot and replay consistency (`__proto__`, throwing and unstable getters, inherited properties), digest equivalence, determinism |
| `validator.test.ts` | Each structural invariant on hand-corrupted states; transition rules on structurally valid but wrong post-states |
| `engine.property.test.ts` | fast-check properties (below) |

Property-based tests (fast-check, random seed per run; on failure fast-check prints the seed and the shrunk counterexample):

- **Reference model** (`support/referenceModel.ts`). It models tabs as an array, each history as an array of entries with a cursor, and branches as array slices, with its *own* ID counters. It shares no code with the engine, and the projection of engine state reads hash-map buckets directly. After every command the test checks:
  - outcome and reason;
  - tab order, active tab, every history, every archived branch (ID, fork, replacement, entries);
  - every entry's parent and all identifier counters;
  - structural validity of applied states;
  - that non-applied commands keep the identical state object.

  The test runs three generators: a navigation-heavy mix (300 runs of up to 200 commands), a tab-churn mix that opens, closes and switches up to 40 tabs (200 runs of up to 300 commands), and long sequences (15 runs of 1,000–2,000 commands).
- **Event integrity and replay readiness** (100 runs):
  - the log array and every event are deep-frozen;
  - `seq` is contiguous and digests chain;
  - every earlier state is still frozen and still matches its event's digest after later commands;
  - feeding the logged commands, after a JSON round trip, into a fresh engine reproduces an identical log and state.
- **Corrupted states** (300 runs): a random valid state is corrupted in one of four ways (a link redirected to another or missing tab, a tab deleted from the map, a missing active tab, a missing head). The corruption is always detected, `applyCommand` rejects it with `CORRUPTED_STATE` without changing it, and the constructor throws `InvalidStateError`.

Sensitivity checks: bugs were deliberately introduced one at a time, and the suite caught each one. Phase 1 used three: the wrong neighbour activated on close, the archive order reversed, and forward history dropped instead of archived. Phase 2 added three more: the close-tab rule changed identically in *both* the executor and the transition validator (caught only by the reference model, as intended), a stale log snapshot, and executing the raw input instead of the logged snapshot.

## Design decisions

- **Plain data everywhere.** The hash map, linked list and stacks are made of objects, arrays and ID strings. States can therefore be cloned, deep-frozen, compared with `toEqual`, digested, and later stored in IndexedDB without custom serializers.
- **Clone-validate-commit.** Each command works on a full deep copy. This is simple and obviously isolated, at a cost of O(state) per command (see complexity).
- **Committed states are deep-frozen.** Any later mutation attempt throws, so old state objects remain valid snapshots for future time-machine features.
- **Pure core plus a thin stateful shell.** `applyCommand` is a pure function; `NavigationEngine` only holds the current state and the log.
- **Deterministic IDs.** `tab-N`, `entry-N` and `branch-N` come from monotonically increasing counters stored in the state. They are never reused, even after a tab closes.
- **Environment-independent URL check.** It is syntactic: `scheme:rest`, no whitespace or control characters, at most 2,048 characters. It does not use the platform `URL` parser, so results cannot differ between browsers and Node.
- **Closing the last tab is rejected**, so the state always has an active tab.
- **Closing a tab deletes its entries and archived branches.** The event log still records them. Reopening closed tabs is out of scope.

## Known limitations

- **Per-command cost is O(state size).** Every command clones, validates (pre-state, candidate and transition), freezes and digests the whole state, so a session of n commands costs O(n²). Measured on one development machine (Vitest, single run, not a benchmark): 1,000 commands took 0.83 ms per command (651 entries); 8,000 commands took 7.2 ms per command (5,201 entries). Fine for interactive sessions of hundreds to a few thousand commands; not for very long sessions. Possible fixes include caching validation of frozen committed states, structural sharing, and incremental validation.
- **The hash map never shrinks** after deletions.
- **The digest is not a strong hash.** It concatenates two 32-bit FNV-1a passes, which are correlated (their lowest bits are identical functions of the input), so its effective strength is below 64 bits. It is suitable for detecting accidental replay divergence, not for integrity against deliberate tampering. Equal states always give equal digests, regardless of hash-map capacity or object key order. Unequal states can, rarely, collide.
- **Extra properties on commands are ignored**, not rejected.
- **Visiting the current URL is a no-op.** There is no reload semantics.
- **The validator assumes JSON-like data.** Exotic corruptions (getters, proxies, prototype tricks) are reported as `MALFORMED_STATE` at best.
- **Reading `engine.log` copies it.** The first read after each append costs O(L) for L events (a frozen snapshot). A caller that reads the log after every command pays O(L) per command.
- **Unknown extra fields in a supplied state are dropped** by the constructor's copy rather than rejected.
- **Property-based tests use a fresh random seed on each run**, so coverage differs slightly between runs.
