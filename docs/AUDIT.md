# Phase 2 Engine Audit

Scope: the Phase 1 engine (`src/engine`, `src/types`, `src/utils`) and its tests. Baseline before the audit: `npm run check` passed with 110 tests in 6 files.

Every defect below was reproduced before it was fixed: first with a throwaway probe, then with a regression test that failed before the fix and passes after it.

## Confirmed defects (fixed)

| ID | Severity | Defect | Location (after fix) | Regression tests |
|---|---|---|---|---|
| F1 | High | The constructor stored a supplied state by reference and neither validated nor froze it. Mutating the caller's object changed `engine.state`. An invalid state was silently accepted. | `engine.ts` `adoptState`, `InvalidStateError`, constructor | `engine.test.ts` › constructor state boundary (6 tests) |
| F2 | High | `engine.log` returned the internal mutable array, so `log.length = 0` erased the audit log. | `eventLog.ts` `EventLog.events` | `engine.test.ts` › immutability of committed data |
| F3 | High | An own `__proto__` key in a command (e.g. from `JSON.parse`) was copied by assignment, which replaced the logged copy's prototype. The original was rejected as MALFORMED_COMMAND, but replaying the logged command *applied a VISIT*. | `eventLog.ts` `copyValue` (`defineProperty`) | `engine.test.ts` › command snapshot and replay consistency |
| F4 | Medium | A command whose property getter throws made `dispatch` and `applyCommand` throw, and nothing was logged. Both are documented never to throw. | `engine.ts` `parseCommand` (try/catch), `eventLog.ts` `copyCommand` | same group |
| F5 | Medium | The command was parsed from the raw input but logged from a separate later copy. Input whose getters return different values on each read produced a log that did not match what was executed. | `engine.ts` `dispatch` now parses and logs one snapshot | same group |
| F6 | Medium | Parsing read inherited properties (`raw.type` through the prototype chain). | `engine.ts` `parseFields` (own properties only) | same group |
| F7 | Medium | `cloneState` spread entries, branches and counters, so unknown extra fields on a supplied state were shared by reference with the engine's copy. | `engine.ts` `cloneState` (explicit fields) | constructor group (extra fields) |
| F8 | Low | `stackDrain` stopped at the first `undefined` item. Not reachable with valid states. | `stack.ts` `stackDrain` | `stack.test.ts` |
| F9 | Low | `createHashMap(NaN)` (or 0, or a fraction) produced an unusable map. Only ever called with the default. | `hashMap.ts` `createHashMap` (`RangeError`) | `hashMap.test.ts` › edge cases |
| F10 | Low | `verifyHashMap` threw on a `null` bucket entry instead of reporting it; inside the validator this aborted the remaining checks. | `hashMap.ts` `verifyHashMap`, `validator.ts` `indexBuckets` | `hashMap.test.ts` › edge cases |
| F11 | Low (docs) | The digest was documented as "64-bit", but its two FNV-1a passes are correlated (the lowest bits matched in 200 of 200 probes). | `digest.ts` header, `ARCHITECTURE.md` | — |

## Audited with no defect found

These areas now have tests targeting the high-risk cases. The new tests passed immediately, which confirms the existing behaviour:

- **Transaction pipeline:** rejected and no-op commands keep the identical state object; candidates never share objects with committed states.
- **Branch archive:**
  - discarded entries are ordered nearest first, with correct fork and replacement links;
  - several branches can fork from the same entry;
  - a branch whose fork entry is later archived stays valid;
  - repeated URLs inside a branch get distinct entry IDs;
  - closing a tab leaves no reference to it anywhere.
- **Hash map:**
  - forced bucket collisions, including deletion from the middle of a chain;
  - growth and rehashing;
  - empty, `__proto__`-like, unicode, lone-surrogate and 10,000-character keys;
  - a fast-check comparison against the built-in `Map` (200 runs).

  Bucket distribution for engine IDs is good: 6,000 keys give a longest chain of 5.
- **Circular list:**
  - self-links, split cycles, dangling links, missing nodes, and missing active or head tabs are all detected;
  - random open/close/switch orders over 40 tabs agree with the reference model;
  - every traversal is bounded by the tab count, so validation terminates on any cycle;
  - cyclic *object* graphs (e.g. `history` pointing at its own node) are reported as violations, and the digest returns `'unreadable'`.
- **Determinism and digests:**
  - identical command sequences give identical states and logs;
  - digests do not depend on hash-map capacity or key order, and change when any logical field changes;
  - counters are deterministic;
  - logged commands replay to an identical log after a JSON round trip.
- **Reference model independence:** extended so it allocates its own entry and branch IDs and tracks parents. A bug introduced identically into the executor *and* the transition validator is caught by the model alone.

## Theoretical risks (not fixed)

- `deepFreeze` stops at objects that are already frozen. A shallowly frozen object with mutable children would stay partly mutable. No such object can reach a committed state, because every committed state and event is built from fresh copies.
- `applyCommand(state, input, execute)` accepts a custom executor. Its result is still fully validated, so this is not a validation bypass. `NavigationEngine` does not expose it.
- The transition validator re-implements every command's rules. Future command changes must update both places; the reference model detects disagreement.

## Product behaviour (unchanged; improvements for later approval)

The documented behaviours were preserved. Visiting the current URL is a no-op, closing the last tab is rejected, and closing a tab deletes its entries and branches, so closed tabs cannot be reopened. Possible improvements:

1. A RELOAD command, or a flag that records a same-URL visit.
2. Reopen-closed-tab: keep closed tabs in a bounded "recently closed" archive instead of deleting their data.
3. Close-last-tab policy: optionally replace the last tab with a fresh `about:blank` tab instead of rejecting.
4. Open new tabs next to the active tab (browser-like) as an option.
5. A strict command schema that rejects unknown extra properties.
6. Bounded history length per tab, with eviction into the archive.

## Phase 4 findings

| Severity | Finding | Fix |
|---|---|---|
| Medium (test quality) | fast-check v4's default `size: 'small'` capped every generated command sequence at about 10 commands, regardless of `maxLength`. Property tests documented as "up to 200/300 commands" ran median-4 sequences, and the "1,000–2,000" test ran about 1,000. | All sequence generators set `size: 'max'` (median 91 and maximum 200 for `maxLength: 200`, seed 7). All properties still pass. The property files now take about 22 s. |
| Low | `copyCommand` kept `-0`, which JSON cannot represent, so a live (not JSON round-tripped) session containing it would fail replay's canonical-form check. | `-0` is logged as `0`; regression test in `replay.test.ts`. |
| Low (design) | Events could not be tied to their position in a session; a modified command was only detectable through its effects. | Events gained `commandDigest` and a chained `eventDigest` (see REPLAY.md). |

## Phase 7A findings

| Severity | Finding | Fix |
|---|---|---|
| Medium | `compareSessions` reported `SHARED_HISTORY` for any two histories with identical verified start content and events, including independently created sessions. Equivalent content is not evidence of ancestry. | `relationship.ancestry` (`SAME_SOURCE`, `VERIFIED_LINEAGE`, `CLAIMED_COMMON_FORK`, `NOT_ESTABLISHED`) and a new kind `EQUIVALENT_CONTENT`. Regression tests in `whatIf.test.ts`; one Phase 6 expectation (equal states with different lineage) was updated accordingly |

## Performance notes for Phase 7

The verified per-command cost is O(S log S): pre-validation, cloning, candidate validation, two transition snapshots, a deep freeze and a digest sort, each O(S). These numbers are unchanged from Phase 1. Opportunities, none implemented:

- **Trusted-state registry.** Skip re-validating the pre-state only for states the engine itself validated and committed, tracked in a module-private `WeakSet` filled at commit time. Being frozen is *not* sufficient proof. States from the constructor would enter the registry only after `adoptState` validation.
- **Incremental validation.** Re-validate only the touched tab(s), the archive tail and the counters, and keep a periodic full validation.
- **Structural sharing.** Copy only the touched tab node, its arrays and new entries, instead of cloning the whole state.
- **Incremental digest.** Keep per-tab and per-entry hashes, so a command rehashes only what changed and the full sort disappears.
- **Log reads.** Expose `eventAt(i)`/`size` or a chunked frozen log, so reading the log is not O(L) per append.
- **Single snapshot.** Build the pre-state snapshot once and reuse it for both expected-state derivation and comparison.
- **Replay inherits the dispatch cost** (measured 0.37–1.57 ms per event for 500–2,000 events), so every optimization above speeds up replay equally. A checkpoint-aware verifier could also skip re-validating states it reached by verified replay *within the same timeline*, but only under the trusted-state rules above.
- **Recovery costs two replays** (diagnosis, then rebuilding the resumed engine through `dispatch`; measured 3.1 s each at 2,000 events). A privileged rebuild from the verification pass's own events and states would halve this. It must not accept caller-supplied state or history, only the output of the same verification pass.
- **Comparison replays parent histories** to verify lineage and common-ancestor states (1.1 s at 2,000 parent events). It could reuse caller-supplied verified `ReplayTimeline`s (already accepted as sides and as context), or cache verified ancestor states per timeline.
- **Persistence:** load and import each cost two replays (diagnose plus rebuild): 6.3 s at 2,000 events under fake-indexeddb. Save costs one. The trusted-state and single-rebuild items above apply directly.
