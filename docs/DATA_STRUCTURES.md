# NavTrace Data Structures

All structures are implemented in this repository and stored as plain data (objects, arrays, strings and numbers), so a whole state can be cloned, frozen, compared and serialized.

## State shape

```ts
BrowserState {
  tabs: HashMap<TabNode>          // tab ID → node of the circular list
  headTabId: TabId                // first tab in display order
  activeTabId: TabId
  entries: HashMap<NavigationEntry> // entry ID → entry (live and archived)
  archive: ArchivedBranch[]       // discarded forward branches, oldest first
  counters: { nextTabId, nextEntryId, nextBranchId }
}
TabNode         { id, prevId, nextId, history: { back: EntryId[], current: EntryId, forward: EntryId[] } }
NavigationEntry { id, tabId, url, parentId: EntryId | null }
ArchivedBranch  { id, tabId, forkEntryId, replacedByEntryId, entryIds: EntryId[] }
```

## Hash map (`engine/hashMap.ts`)

Separate chaining with string keys and 32-bit FNV-1a hashing. It starts with 8 buckets (an explicit capacity must be a positive integer, otherwise `RangeError`) and doubles when `size / buckets > 0.75`. Measured distribution for engine-style keys: 6,000 `entry-N` keys in 8,192 buckets give a longest chain of 5. Keys are only ever engine-generated IDs, or user-supplied tab IDs that have already passed format validation, so hash flooding is not a practical concern. Delete splices the entry out of its bucket, and the map never shrinks. The layout is a deterministic function of the operation sequence. `verifyHashMap` checks that every key sits in its hash bucket, that keys are unique, and that `size` matches the stored entry count.

It is used for O(1) average lookup of tabs by ID and of entries by ID.

**Copy-on-write buckets (Phase 7B).** A map may share frozen bucket arrays and frozen bucket entries with the immutable map it was derived from. `hashMapSet` and `hashMapDelete` never write into a frozen bucket: they first replace it with a private copy, O(bucket length). An existing key gets a new entry object rather than an in-place update. Maps without frozen buckets behave exactly as before. A resize rebuilds every bucket, so nothing is shared afterwards. The engine uses this for the entry map of each new state: only buckets a command touches are copied, and all others are shared with the previous (frozen) state.

## Back and Forward stacks (`engine/stack.ts`)

Each tab has its own two arrays with the top at the end: `back.at(-1)` is where BACK goes and `forward.at(-1)` is where FORWARD goes. All engine access goes through `stackPush`, `stackPop`, `stackIsEmpty` and `stackDrain`. `stackDrain` empties a stack in pop order (nearest first).

A tab's linear history, oldest first, is `[...back, current, ...forward.reverse()]`.

## Circular doubly linked list (`engine/tabCycle.ts`)

Tab nodes link to each other by ID through `prevId` and `nextId`, resolved through the tab hash map. A single tab links to itself. `headTabId` marks display order: new tabs are inserted before the head, i.e. at the end. NEXT_TAB and PREVIOUS_TAB follow one link, so wrap-around needs no special case.

## Identifiers

`tab-N`, `entry-N` and `branch-N`, with N taken from counters in the state. Counters only increase and IDs are never reused. The initial state is `tab-1` showing `entry-1` (`about:blank`), with counters `{ 2, 2, 1 }`.

## Action log (`engine/eventLog.ts`)

An append-only array of frozen events. `seq` equals its 1-based position. The event format is described in [ARCHITECTURE.md](ARCHITECTURE.md#event-format).

## Branch archive (`engine/branchManager.ts`)

When VISIT runs while the forward stack is non-empty, the forward stack is drained into a new `ArchivedBranch`:

- `forkEntryId`: the entry that was current when the branch was discarded. It is the parent of both the archived entries and the new entry.
- `replacedByEntryId`: the newly visited entry.
- `entryIds`: the discarded entries, nearest to the fork first, each one the parent of the next.

Archived entries stay in `entries`. `RESTORE_BRANCH` makes a branch the active path again. It consumes that branch, trims overlapping branches (keeping their IDs and tips, re-forking them), and archives the displaced active suffix as a new branch; see [FEATURES.md](FEATURES.md#branch-restoration). Closing a tab removes its branches.

**Partition invariant:** a tab's entries are split into disjoint parent-linked chains, namely the live path and the archived segments. A segment's fork may itself lie in another archived segment (nested branches).

## Navigation parent relationships

A visit creates an entry whose `parentId` is the tab's entry that was current at that moment. A tab's first entry has `parentId: null`. Because BACK/FORWARD never create entries and VISIT always archives the forward stack, the parent links form a tree per tab:

- the live linear history is one root-to-leaf path;
- each archived branch is a path hanging off its fork entry.

## Structural invariants

Checked by `validateState` on every input state and every applied candidate:

| Area | Invariant | Violation code |
|---|---|---|
| Counters | Each counter is a positive safe integer | `INVALID_COUNTER` |
| Hash maps | Keys in correct buckets, unique, `size` correct | `HASH_MAP_CORRUPT` |
| Tabs | At least one tab | `NO_TABS` |
| Tabs | Map key equals `node.id` (unique tab IDs) | `TAB_KEY_MISMATCH` |
| IDs | Well-formed and below the matching counter (tabs, entries, branches) | `INVALID_ID`, `ID_NOT_BELOW_COUNTER` |
| Ring | Head and active tab exist | `HEAD_TAB_MISSING`, `ACTIVE_TAB_MISSING` |
| Ring | Every `nextId`/`prevId` points at an existing tab | `BROKEN_TAB_LINK` |
| Ring | `next.prevId === id` and `prev.nextId === id` | `NON_RECIPROCAL_TAB_LINK` |
| Ring | Traversal from head by `nextId` and by `prevId` visits every tab exactly once and returns to head | `RING_TRAVERSAL_MISMATCH` |
| Entries | Map key equals `entry.id`; URL is a valid normalized URL | `ENTRY_KEY_MISMATCH`, `INVALID_ENTRY_URL` |
| Histories | Every referenced entry exists and belongs to the referencing tab (independent histories) | `ENTRY_MISSING`, `ENTRY_TAB_MISMATCH` |
| Histories | Linear history is a parent chain starting from `null` | `INVALID_PARENT` |
| Uniqueness | Each entry is referenced exactly once across all histories and branches | `DUPLICATE_ENTRY_REFERENCE`, `ORPHAN_ENTRY` |
| Archive | Branch IDs unique and ascending; tab open; non-empty; fork exists in the same tab; replacement is a sibling (child of the fork); branch entries chain from the fork | `INVALID_BRANCH`, `INVALID_PARENT` |
| Ancestry (Phase 3) | Following parent links from every entry reaches its own tab's root (the first live entry) without revisiting an entry: no cycles, complete reachability | `NAVIGATION_CYCLE`, `UNREACHABLE_ENTRY` |
| Any | Data that cannot be read as the expected shape | `MALFORMED_STATE` |

Transition-specific rules (forward invalidation, preservation of unrelated tabs, the correct active tab and so on) are separate and are listed in [ARCHITECTURE.md](ARCHITECTURE.md#two-validation-layers).

## Complexity

Notation: T = open tabs, E = stored entries (live and archived), B = archived branches, S = T + E + B + bucket count (total state size), F = forward-stack size of the active tab.

### Individual data-structure operations

| Operation | Time | Notes |
|---|---|---|
| Hash map get / has / set / delete | O(1) average, O(n) worst | Worst case if all keys collide. Set includes amortized O(1) resize; a single resize is O(n) |
| Stack push / pop | O(1) amortized | Array end operations |
| Ring append / remove / next / previous | O(1) average | Constant link updates plus hash lookups |
| Archive forward branch | O(F) | Drains the forward stack |
| Close tab: discard history and branches | O(H + B + A) | H = the tab's live entries, A = its archived entries |
| Ring traversal (validation only) | O(T) | |
| Branch lookup by ID | O(B) | Linear scan of the archive |
| Ancestry reconstruction (`entryAncestry`) | O(D) | D = depth of the entry; one hash lookup per ancestor |
| Branch restoration (`restoreBranch`) | O(D + L + A_t + B) | L = live entries of the tab, A_t = its archived entries; one path-position map, one cut per chain |
| Navigation graph (`getNavigationGraph`) | O(N log N + B) | N = the tab's entries; sort by entry number; depths memoized (O(N)) |
| Other queries | O(B), O(L) or O(D) | Plus copying the result |

### Complete cost of one dispatched command

Since Phase 7B; the original (pre-7B) costs are kept in brackets where they changed. S = state size, T = tabs, L = live history entries, Bk = entry-map buckets, B = branches, E = entries.

| Step | Time |
|---|---|
| Pre-state structural validation | O(1) for a trusted engine state (WeakSet lookup); O(S) for any other state [always O(S)] |
| Command parsing | O(URL length) |
| Candidate | Trusted state: O(T + L + Bk + B) pointer and small-array copies, no entry or branch allocated; untrusted state: full O(S) copy [always O(S) full copy] |
| Execute | Operation cost above (O(1) to O(F + H + B)) |
| Candidate structural validation (applied only) | O(S) |
| Transition validation (applied and no-op) | O(S): views of both states (records referenced, not copied [copied]), then comparison; shared records compare by identity in O(1) |
| Deep freeze (applied only) | O(T + L + Bk + changed records): shared frozen parts are skipped [O(S)] |
| State digest (applied only) | O(E log E) key sort plus one FNV pass over the O(S)-character canonical text, written directly for the known state shape [O(S log S) generic serialization and two FNV passes] |
| Command snapshot (`copyCommand`) and log append | O(size of command) |
| First read of `engine.log` after an append | O(L) to build the frozen snapshot (L = events logged) |

Total per command: **O(S log S)**, still dominated by O(S) passes: candidate validation, transition validation and the digest's text pass. Phase 7B reduced the constants (see [PERFORMANCE.md](PERFORMANCE.md)), not the asymptotic bound. Constructing an engine from a supplied state costs O(S): it validates twice, clones once and freezes once.

These figures were re-checked line by line against the implementation in the Phase 2 audit (`docs/AUDIT.md`). They match. The only new costs are the command snapshot and the log snapshot added in Phase 2, both listed above. The O(S log S) per-command total is unchanged. Rejected commands stop early (after pre-validation, or after execution), but still cost at least O(S) for the pre-state validation.

Space: one live state, plus a candidate during dispatch. Since Phase 7B, consecutive states share unchanged entries, buckets and branches, so each additional retained state (for example a checkpoint) costs O(T + L + Bk + changed records) rather than a full O(S) copy. Old states are only retained if a caller keeps references. The log grows by O(1 + command size) per command.

Over a session of n commands, S grows by at most O(1) per command, so total time is **O(n² log n)** worst case.

Phase 3 effect on the per-command cost:

- **Structural validation** gains the ancestry check, which is O(E) because each entry is walked once (memoized). The O(S) bound is unchanged.
- **RESTORE_BRANCH** costs the shared O(S log S) (clone, two validations, freeze, digest) plus the O(D + L + A_t + B) restoration and an O(S) transition derivation. The executor itself is never the bottleneck.
- **Query functions** are not part of dispatch; each call costs only what is listed above.

Measured (one development machine, Node 26, single Vitest run, deterministic 60% VISIT / 20% BACK / 10% NEXT_TAB / 5% OPEN_TAB / 5% FORWARD mix; indicative only):

| Commands | Entries at end | Total | Per command |
|---|---|---|---|
| 1,000 | 651 | 0.83 s | 0.83 ms |
| 2,000 | 1,301 | 3.2 s | 1.6 ms |
| 4,000 | 2,601 | 13.5 s | 3.4 ms |
| 8,000 | 5,201 | 57.8 s | 7.2 ms |

Per-command time grows roughly linearly with state size, as the analysis predicts.

### Replay (Phase 4)

| Operation | Time |
|---|---|
| Replay or verify one event | Same as dispatching it, O(S log S), plus O(event size) canonical comparisons |
| Replay to position p from a checkpoint at c | O((p − c) · S log S) |
| Full replay of N events | O(N · S log S); S grows with N, so O(N² log N) worst case |
| Reading a session record | O(session size): JSON checks and copy, initial-state validation |
| Checkpoint storage | O(min(N / interval, max) · S) memory; no extra time, because checkpoint states are the replayed states themselves |

Measurements are in [REPLAY.md](REPLAY.md#complexity-measured).

### Recovery (Phase 5)

| Operation | Time |
|---|---|
| `diagnoseSession` | One verification pass, O(N · S log S); a failure at event k costs O(k · S log S) |
| Snapshot assessment | O(S): structural validation plus field-by-field comparison |
| `resumeRecovered`, `acceptPartialRecovery` | First call per result: O(1), reusing the engine built during diagnosis (Phase 7B). Later calls: rebuild through `dispatch`, O(k · S log S) for k verified events |

Measurements are in [RECOVERY.md](RECOVERY.md#complexity-measured).

### What-if sessions (Phase 6)

| Operation | Time |
|---|---|
| `forkSession` | Full verification O(N · S log S) (default), or prefix O(k · S log S), or from a verified timeline O(interval · S log S); plus O(S) adoption |
| `compareSessions` | O(k · S log S) replay for provenance and common-ancestor states; O(S) scoped comparison |
| Lineage | O(depth) metadata, ≈ 0.4 KiB per level |

Measurements are in [WHAT_IF.md](WHAT_IF.md#complexity-measured).

### Persistence (Phase 7A)

| Operation | Time |
|---|---|
| `save` | One verification replay O(N · S log S), plus O(record) JSON copy and write |
| `load`, `importRecords` | One replay per session (Phase 7B; previously two), plus O(record) read or parse and structural check. Loading an alternative also verifies its parent once |
| `update` of a previously saved live engine | Replay of the new events only, plus O(events) record checks and copying |
| `list`, `exists`, `rename`, `delete`, `exportRecords` | O(metadata) or O(record); no replay |

Measurements are in [PERSISTENCE.md](PERSISTENCE.md#performance-measured-under-node-with-fake-indexeddb-not-browser-indexeddb).
