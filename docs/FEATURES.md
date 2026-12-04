# NavTrace Features

## Phase status

| Feature | Status |
|---|---|
| Independent per-tab Back/Forward stacks | Phase 1, implemented |
| Circular tab cycling (circular doubly linked list) | Phase 1, implemented |
| Branching history with archive of discarded forward branches | Phase 1 |
| Branch restoration (`RESTORE_BRANCH`), branch switching, read-only query and graph API | Phase 3 |
| Transactional dispatcher with structural and transition validation | Phase 1, implemented |
| Ordered, replay-ready event log with state digests | Phase 1, implemented |
| Deterministic replay, session records, verified historical states and graphs, checkpointed timeline ([REPLAY.md](REPLAY.md)) | Phase 4 |
| Self-healing recovery: diagnosis, complete and partial recovery, verified resumption ([RECOVERY.md](RECOVERY.md)) | Phase 5 |
| What-if navigation: verified session forking, alternative sessions, lineage, session comparison ([WHAT_IF.md](WHAT_IF.md)). This is distinct from per-tab branch restoration | Phase 6 |
| Local IndexedDB persistence, revision-safe updates, verified loading, recovery saving, JSON export/import ([PERSISTENCE.md](PERSISTENCE.md)) | Phase 7A |
| Engine performance optimization: trusted-state validation skipping, structural sharing, single-pass recovery and loading, incremental engine timelines, denser default checkpoints ([PERFORMANCE.md](PERFORMANCE.md)). No command semantics or formats changed | Phase 7B |
| Approved landing page at `/` with code-split routing ([LANDING.md](LANDING.md)) | Phase 9A |
| Approved application workspace at `/app`, connected to the real engine and IndexedDB: browser simulator, branching history, time machine, recovery lab, what-if navigation, saved sessions, inspector, event log, guided demo ([WORKSPACE.md](WORKSPACE.md)) | Phase 9B |

## Command semantics

Commands are plain objects. Any value can be dispatched; invalid input is rejected, never thrown. Only the command's own properties are read: inherited properties and unknown extra properties are ignored. The engine snapshots the command once, then parses, executes and logs that snapshot. VISIT, BACK and FORWARD act on the active tab.

| Command | Payload | Applied effect | No-op when | Rejected when |
|---|---|---|---|---|
| `VISIT` | `url: string` | Push current onto back; create a new entry (parent = old current); archive and clear forward if non-empty | URL equals the current entry's URL (`SAME_URL_AS_CURRENT`); forward history is kept | URL missing or invalid (`INVALID_URL`) |
| `BACK` | none | Push current onto forward; pop back into current | Back stack empty (`BACK_STACK_EMPTY`) | — |
| `FORWARD` | none | Push current onto back; pop forward into current | Forward stack empty (`FORWARD_STACK_EMPTY`) | — |
| `OPEN_TAB` | `url?: string` (default `about:blank`) | New tab appended at the end of the ring and activated; first entry has no parent | — | URL given but invalid, including `null` (`INVALID_URL`) |
| `CLOSE_TAB` | `tabId?` (default active tab) | Tab removed from the ring with its entries and archived branches. If it was active, the tab to its right becomes active, or the tab to its left if it was the rightmost. If it was the head, the next tab becomes head | — | Malformed ID (`INVALID_TAB_ID`); no such tab (`UNKNOWN_TAB`); it is the only tab (`CANNOT_CLOSE_LAST_TAB`) |
| `SWITCH_TAB` | `tabId` | Given tab becomes active | Already active (`TAB_ALREADY_ACTIVE`) | Missing or malformed ID (`INVALID_TAB_ID`); no such tab (`UNKNOWN_TAB`) |
| `NEXT_TAB` | none | Activate the next tab; from the last tab, wrap to the first | Only one tab (`SINGLE_TAB_CYCLE`) | — |
| `PREVIOUS_TAB` | none | Activate the previous tab; from the first tab, wrap to the last | Only one tab (`SINGLE_TAB_CYCLE`) | — |
| `RESTORE_BRANCH` | `branchId: string` (`branch-N`) | The branch's tip becomes the current entry and its ancestry becomes the active path (see below) | Never: an archived branch is never on the active path, so a valid restoration always changes the state | Missing or malformed ID (`INVALID_BRANCH_ID`); no such branch, including consumed branches and branches of closed tabs (`UNKNOWN_BRANCH`); branch of another tab (`BRANCH_NOT_IN_ACTIVE_TAB`) |

Applies to every command:

- An input that is not an object, or has no string `type`, is rejected with `MALFORMED_COMMAND`. An unrecognized `type` (matching is case-sensitive) is rejected with `UNKNOWN_COMMAND_TYPE`.
- If the current state is already structurally invalid, every command is rejected with `CORRUPTED_STATE` and the state is left as it was. The event reports `preState: 'invalid'`.
- If the executed result fails validation, the command is rejected with `INVARIANT_VIOLATION` and the previous state is kept.
- No-op and rejected commands leave the exact same state object in place. All commands are logged.

### URL rules

Surrounding whitespace is trimmed first. The trimmed URL must have the form `scheme:rest`, where the scheme matches `[a-z][a-z0-9+.-]*`, case-insensitive. It must contain no whitespace or control characters, and be 1 to 2,048 characters long. Examples: `https://example.com/` and `about:blank` are accepted; `example.com`, `https://a b/` and the empty string are rejected.

### Repeated URLs

Visiting the URL that is already current is a no-op. Visiting any other URL, including one that appears elsewhere in the history or at the top of the forward stack, always creates a new entry with a new ID. That visit invalidates the forward history like any other visit.

### Tab identifiers

Tab IDs have the form `tab-N` and are allocated in order. They are never reused: after closing `tab-2`, the next new tab is `tab-3` or higher.

## Branch restoration

`{ type: 'RESTORE_BRANCH', branchId: 'branch-N' }` acts on the active tab and makes one of its archived branches the active path. Back, Forward and VISIT keep their normal browser behaviour; restoration is a separate command and never happens implicitly.

### Model

Every entry of a tab belongs to exactly one chain:

- the **active path**: root to leaf, including forward entries;
- or an **archived segment**: a chain hanging off a *fork* entry.

A branch is identified by its last entry, the **tip**.

### Semantics

1. The new active path P is the tip's ancestry: root, …, fork, …, tip, following parent links.
2. Back becomes P without the tip, current becomes the tip, and Forward becomes empty.
3. Every other chain of the tab is re-split against P. Because P contains every ancestor of its entries, a chain's entries on P always form a prefix:
   - **Entirely on P** (always true of the restored branch): the segment is consumed and its ID disappears.
   - **Partly on P:** the segment keeps its ID and its tip, loses the prefix, and is re-forked at the last prefix entry.
   - **Not on P:** the segment is unchanged.
   - **The previous active path:** its entries not on P, including any forward entries, become one new archived branch with the next branch ID, forked where it leaves P.
4. No entry is created, deleted or renumbered, and parent links never change. Other tabs and their branches are untouched.
5. For every re-forked or new segment, `replacedByEntryId` is the entry that follows its fork on P.

### Example: switching between siblings

```
VISIT A, VISIT B, BACK, VISIT C   →  active: blank → A → C     archive: branch-1 = A ⟶ [B]
RESTORE_BRANCH branch-1           →  active: blank → A → B     archive: branch-2 = A ⟶ [C]
RESTORE_BRANCH branch-2           →  active: blank → A → C     archive: branch-3 = A ⟶ [B]
```

The same three entries are reused throughout. Each switch consumes one branch ID and allocates the next, so IDs keep increasing and are never reused.

### Example: nested and partial restoration

```
VISIT A, VISIT B, VISIT C, BACK, VISIT D   →  active: blank → A → B → D   branch-1 = B ⟶ [C]
BACK, BACK, VISIT E                        →  active: blank → A → E       branch-2 = A ⟶ [B, D]
                                              (branch-1's fork B now lies inside branch-2)
RESTORE_BRANCH branch-1                    →  active: blank → A → B → C
                                              branch-2 = B ⟶ [D]   (prefix B consumed, re-forked at B, same ID and tip)
                                              branch-3 = A ⟶ [E]   (displaced active page)
RESTORE_BRANCH branch-2                    →  active: blank → A → B → D
                                              branch-3 = A ⟶ [E], branch-4 = B ⟶ [C]
```

### Archive lifecycle

| Event | Effect on the archive |
|---|---|
| VISIT with a non-empty Forward stack | Forward entries become a new branch (next ID) forked at the current entry |
| RESTORE_BRANCH | Restored branch consumed; overlapping branches trimmed (same ID); displaced active suffix becomes a new branch (next ID) |
| CLOSE_TAB | All of the tab's branches and their entries are deleted |
| BACK, FORWARD, OPEN_TAB, SWITCH_TAB, NEXT_TAB, PREVIOUS_TAB | No change |

The archive stays ordered by branch ID. A branch ID always refers to the same tip while it exists.

## Read-only query API (`src/engine/queries.ts`)

Pure functions over a state, for example `engine.state`. Every result is a freshly built, deep-frozen copy that shares nothing with the state. Unknown IDs return `null`.

| Function | Returns |
|---|---|
| `getTabBranches(state, tabId)` | The tab's archived branches (`BranchInfo`, with `tipEntryId`) in archive order |
| `getBranch(state, branchId)` | One branch |
| `getBranchForkEntry(state, branchId)` | The entry the branch hangs off |
| `getBranchEntries(state, branchId)` | The branch's entries, fork outward |
| `getActivePath(state, tabId?)` | `{ tabId, entries, currentIndex }`: root to leaf, including forward |
| `getAncestry(state, entryId)` | Entries from the tab root down to the entry |
| `getNavigationGraph(state, tabId?)` | The tab's full navigation tree (below) |

`tabId` defaults to the active tab.

### Navigation graph

`NavigationGraph = { tabId, rootId, currentId, nodes, edges }` describes navigation relationships (parent links), not event order.

- **Nodes:** one per entry of the tab, live or archived, ordered by entry number. Each has `{ id, url, tabId, parentId, status, branchId, depth }`.
  - `status` is `'back'`, `'current'` or `'forward'` for entries on the active path, and `'archived'` (with `branchId`) for entries in a branch.
  - Repeated URLs are separate nodes, because they have different entry IDs.
- **Edges:** one per parent link, `{ id: 'entry-P->entry-C', from: 'entry-P', to: 'entry-C' }`, ordered by child entry number.

The graph contains no layout information.
