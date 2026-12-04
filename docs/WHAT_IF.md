# NavTrace What-If Navigation and Session Forking

Status: Phase 6. Engine only: no UI, persistence, merging or rebasing. Code is in `src/engine/whatIf.ts` and `src/types/whatIf.ts`.

## Forking is not branch restoration

| | Branch restoration (`RESTORE_BRANCH`, Phase 3) | Session forking (Phase 6) |
|---|---|---|
| Scope | One tab's history *inside* a session | A whole browser state, *outside* the session |
| Effect | Changes the live session (and is logged in it) | Creates a new, independent session; the parent is never changed |
| History | Same event log, same identifier counters | New event log starting at its own event 0; counters continue from the fork state, separately from the parent |

## Forking semantics

`forkSession(source, { position?, verify?, id?, label?, parentId? })` creates an `AlternativeSession` from a verified historical state.

- **Sources:**
  - a `NavigationEngine`;
  - an `AlternativeSession` (nested fork);
  - a `ReplayTimeline`, whose verified checkpoints are reused;
  - a replay-session record or an alternative-session record (also after JSON).
- **Position:** `0` (the initial state), any `k` up to the event count, or `'latest'` (the default). Anything else is rejected with `INVALID_POSITION`.
- **Verification:**
  - `FULL_SESSION` (the default): every source event and the footer must verify. A corrupted event *after* the fork point still fails the fork.
  - `PREFIX`: only the initial state and events `1..position` are verified. The lineage records `verification: 'PREFIX'` and `verifiedThrough: position`. Nothing is implied about later events.
- **Failures:**
  - `INVALID_OPTIONS`, `INVALID_POSITION`;
  - `INVALID_LINEAGE` (a malformed alternative-session record);
  - `SOURCE_UNVERIFIED`, carrying the underlying `replayFailure` (for example `UNSUPPORTED_VERSION`, `OUTCOME_MISMATCH`).

  A failing source is **never** partially recovered by a fork. Recovery stays an explicit decision ([RECOVERY.md](RECOVERY.md)).
- **The fork state** is reconstructed by verified replay and adopted by `new NavigationEngine(state)`. It keeps every tab, history, archived branch (including nested restorations) and identifier counter of the parent at that position.

## Alternative session lifecycle

An `AlternativeSession` wraps its own `NavigationEngine` plus frozen `lineage`:

- its event 0 is the fork state;
- its own log starts at `seq 1`;
- it uses the normal dispatcher, validator, branch archive and audit events for all nine commands;
- nothing is appended to the parent's log, and the parent's engine, state, log and checkpoints are only read.

Sibling alternatives are separate engines and cannot affect each other. Instances are created only by `forkSession` or `openAlternativeSession`; a module-private token blocks direct construction.

| Member | Purpose |
|---|---|
| `dispatch(command)` | Normal transactional dispatch on the alternative |
| `state`, `initialState`, `initialStateDigest`, `log`, `engine` | Inspection; `engine` works with every existing API (queries, replay, recovery) |
| `capture()` | `AlternativeSessionRecord`: `{ format: 'navtrace.alternative-session', formatVersion: 1, lineage, session }`. `session` is an unchanged replay session |
| `verify()` | Independent replay verification of the alternative's own history |

## Lineage

`ForkLineage` is JSON-compatible, deep-frozen metadata:

| Field | Meaning |
|---|---|
| `id`, `idSource` | Instance identifier. `CALLER` means it was supplied by the caller. `DERIVED` means `fork-<fingerprint>`, which is **not unique**: two default forks of the same point share it. Pass `id` when instances must be told apart |
| `label` | Optional caller label |
| `fingerprint` | Deterministic content fingerprint of the fork point: parent initial digest, position, prefix digest, fork-state digest and the parent fingerprint. It does not include `id` or `label` |
| `depth` | 1 for a fork of a root session; parent depth + 1 for nested forks |
| `parent` | `{ id, initialStateDigest, position, prefixEventDigest, eventCount, verification, verifiedThrough }`. `id` is the parent alternative's `id`, or the caller's `parentId` for a root session, or null |
| `forkStateDigest` | Digest of the fork state, which is the alternative's `initialStateDigest` |
| `parentLineage` | The parent's lineage for nested forks (metadata only, O(depth), no states) |

No clocks, random values or global registry are involved.

**Lineage is a claim.**

- `validateLineage(value)` checks only structure and internal consistency:
  - formats and types;
  - digest shapes;
  - position range and verification consistency;
  - depth and parent-id chaining;
  - fingerprint and derived-id recomputation.
- **Provenance** is established only by `openAlternativeSession(record, { parent })` or `verifyForkProvenance(alternative, parent)`. Both replay the supplied parent to the fork position, compare the prefix digest and then compare the parent state with the alternative's initial state **by content**. A lineage that anchors to the right parent prefix but describes a different fork state is rejected (`PROVENANCE_MISMATCH`).
- Without the parent, provenance is reported as `UNVERIFIED`.

## Identifier scope and comparison rules

`compareSessions(left, right, { context? })` compares two sides. Each side is a source (as above) or `{ source, position }`.

1. **Find the deepest verified common history:**
   - **`CONTENT_PREFIX`:** both histories start from identical verified content (digest equality *and* content comparison) and share their first k event digests. The state at k is confirmed equal by content.
   - **`LINEAGE`:** a side's lineage anchors are matched, by verified provenance, against the known histories (the other side and `context`). Each fork state is confirmed by content, and walking up nested lineage requires each intermediate history to be known.
2. **Scope identifiers.** Tab, entry and branch IDs below the common ancestor's counters are `shared`: they existed in the common ancestor, and IDs are never reused. Anything allocated after divergence is scoped `left` or `right`. **Equal raw IDs from different sides are never matched.** Two siblings that each visit a page after forking both allocate `entry-10`; the comparison reports `{ scope: 'left', id: 'entry-10' }` and `{ scope: 'right', id: 'entry-10' }` as different entries.
3. **Report:**
   - **Tabs** (shared tabs first, then side-local tabs). Each tab lists which side has it, its current page, its back and forward counts, its active path as scoped IDs and URLs, `sameCurrentEntry` and the length of the shared path prefix.
   - **Active tab.**
   - **Entries:**
     - the shared count;
     - inherited entries removed on either side (for example after closing a tab);
     - entries created on each side, with scoped parent and tab.
   - **Branches:** shared and unchanged, shared but changed (for example trimmed by a restoration), removed, and created per side.
   - **Graph edges** by scoped identity.
   - **Counters**, side-local event counts and lineage summaries.
   - **An identity-free `currentUrls` view.**
4. **Ancestry is reported separately from content (Phase 7A).** `relationship.ancestry` is one of:
   - `SAME_SOURCE`: the same source object was passed for both sides;
   - `VERIFIED_LINEAGE`: the lineage chains meet in a history verified by content;
   - `CLAIMED_COMMON_FORK`: both lineages name the identical fork point and the fork states are content-equal, but the parent was not supplied;
   - `NOT_ESTABLISHED`.

   A verified common content prefix without established ancestry, such as two independently created sessions that received the same commands, is `kind: 'EQUIVALENT_CONTENT'`, not `SHARED_HISTORY`. Equivalent content is not evidence of shared ancestry. Its `shared`-scoped identifiers denote content-identical objects, not proven shared instances.
5. **Unrelated sessions** (no verified common history) get `kind: 'UNRELATED'`:
   - no shared identifiers;
   - only identity-free content (URLs) is comparable;
   - an explanation is given. If both lineages name the same parent, the explanation asks for that parent in `context`, which is needed for siblings forked at *different* positions.

Two alternatives with equal states but different lineage (for example, forked before and after a no-op event) are `SHARED_HISTORY` by content, with `lineageEqual: false` and different fingerprints.

Comparison only reads, and returns deterministic, deep-frozen, JSON-compatible results. When a side is a `ReplayTimeline`, its event digests are not available, so its content prefix with another history is limited to position 0 (conservative: it never over-claims).

## Replay and recovery compatibility

- `captureSession(alt.engine)` / `alt.capture().session` are ordinary replay sessions. `replaySession`, `ReplayTimeline`, `getNavigationGraphAt` and `diagnoseSession` work unchanged. The replay-session format is unchanged; lineage travels next to it in the alternative-session record.
- `openAlternativeSession(record, { currentState?, parent? })` reopens an alternative through the recovery API (`diagnoseSession` and `resumeRecovered`). It keeps the alternative's own history (sequence numbers, digest chain, counters) and its lineage:
  - the lineage is re-validated and must match the session's initial state (`LINEAGE_MISMATCH`);
  - a session that is not `HEALTHY` or `FULLY_RECOVERED` returns `NOT_RECOVERABLE` with the recovery result.

  Partial recovery remains an explicit `acceptPartialRecovery` on `record.session`. The caller keeps the lineage from the record; a partially recovered continuation is a plain engine until it is captured again with that lineage.

## API example

```ts
const parent = new NavigationEngine()
// … user browses …
const timeline = new ReplayTimeline(captureSession(parent), { checkpointInterval: 50 })
timeline.verify()

const result = forkSession(timeline, { position: 12, id: 'try-docs', label: 'What if I had opened the docs?' })
if (!result.ok) throw new Error(result.failure.message)
const alt = result.alternative
alt.dispatch({ type: 'VISIT', url: 'https://docs.test/' })

const comparison = compareSessions(parent, alt, { context: [] })
// comparison.relationship → SHARED_HISTORY via LINEAGE at parent position 12
// comparison.entries.createdRight → the docs visit, scoped 'right'

const stored = JSON.stringify(alt.capture())                               // for a later persistence phase
const reopened = openAlternativeSession(JSON.parse(stored), { parent })   // provenance: 'VERIFIED'
```

## Complexity (measured)

Notation: N = parent events, S = state size, k = fork position.

| Operation | Cost |
|---|---|
| `forkSession` (`FULL_SESSION`) | One full verified replay of the parent, plus O(S) adoption. For a live engine or alternative (Phase 7B), the verified timeline is cached per engine (`engineTimeline`): repeated forks of an unchanged engine replay nothing, and after new commands only the new events are verified |
| `forkSession` (`PREFIX`) | Replay of k events |
| `forkSession` from a verified `ReplayTimeline` | Replay from the nearest checkpoint (≤ interval events), plus O(S) |
| `compareSessions` | Captures (JSON copy) of both sides; replays needed for provenance and common-ancestor states (O(k · S log S)); O(S) comparison |
| `openAlternativeSession` | One replay of the alternative (Phase 7B: the diagnosis engine is reused, no rebuild), plus a parent replay to the fork position when `parent` is given |
| Memory | One full fork state per alternative (it becomes the alternative's event 0); lineage ≈ 0.4 KiB per nesting level |

Measured before Phase 7B (Node 26; median of 3 runs where noted; deterministic command mix; indicative only). Current before-and-after figures are in [PERFORMANCE.md](PERFORMANCE.md):

| Parent events | Fork, `FULL_SESSION` (mid, median of 3) | Fork, `PREFIX` (mid, median of 3) | Timeline build (verify) | Fork from verified timeline (10 forks, average) | One-shot `PREFIX` fork (10 forks, average) | Compare parent vs alternative (+200 events, median of 3) | Verify alternative (200 events, median of 3) |
|---|---|---|---|---|---|---|---|
| 500 | 200 ms | 48 ms | 175 ms | 4.6 ms | 67.5 ms | 68 ms | 113 ms |
| 1,000 | 695 ms | 180 ms | 693 ms | 17.9 ms | 262 ms | 201 ms | 217 ms |
| 2,000 | 3.1 s | 778 ms | 3.1 s | 79.7 ms | 1,113 ms | 1,109 ms | 366 ms |

- **Retained sizes (JSON):**
  - fork state: 20 KiB at 500 events, 40 KiB at 1,000 and 79 KiB at 2,000;
  - alternative record after 200 events: 99 KiB at 500 parent events, 118 KiB at 1,000 and 157 KiB at 2,000;
  - lineage: 394–397 B at depth 1 and about 1.2 KiB at depth 3.
- **Reusing a verified timeline** is the efficient way to create many alternatives from one parent.
- **Comparison cost** is dominated by verifying lineage, which means replaying the parent to the fork position.

## Known limitations

- **No merging, rebasing or promotion.** Alternatives never replace the parent.
- **Siblings forked at different positions** are related only when their parent history is supplied in `context`. Deeper nested provenance needs each intermediate history.
- **Default (derived) IDs are content-based and not unique.**
- **Non-cryptographic digests.** Provenance and common-ancestor claims are confirmed by content, but a consistently rewritten parent *and* child would still verify against each other.
- **Comparison and verified forking replay histories.** They inherit the O(N · S log S) replay cost (Phase 7).
- **Timeline sides** contribute no event-digest prefix in comparisons (conservative).

## Future frontend integration

- **Time-machine scrubbing:** a "fork from here" action calls `forkSession(timeline, { position })` on the scrubber's timeline.
- **Comparison view:** render `comparison.tabs` (shared versus side-local) and use `sharedPathLength` to draw where paths diverge. `createdLeft` and `createdRight` are the "only here" items. Never key UI elements on raw IDs across sides; use `scope:id`.
- **Persistence:** store `alt.capture()`. On load, call `openAlternativeSession(record, { parent })` when the parent is available, and show `provenance`.
