# NavTrace Features

## Phase status

| Feature | Status |
|---|---|
| Independent per-tab Back/Forward stacks | Phase 1, implemented |
| Circular tab cycling (circular doubly linked list) | Phase 1, implemented |
| Branching history with archive of discarded forward branches | Phase 1, archiving only |
| Transactional dispatcher with structural and transition validation | Phase 1, implemented |
| Ordered, replay-ready event log with state digests | Phase 1, implemented |
| Branch restoration, deterministic replay, session recovery, what-if navigation, IndexedDB persistence, frontend | Not started |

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
