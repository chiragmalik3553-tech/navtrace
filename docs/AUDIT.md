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

## Phase 7B findings

| Severity | Finding | Resolution |
|---|---|---|
| Medium (performance) | Loading or importing a session, reopening an alternative and accepting a partial recovery each replayed the session twice: diagnosis, then a rebuild through `dispatch`. | Diagnosis now replays into a fresh engine with `dispatchIf`, committing a step only when its event matches the recording. The first resumption hands out that engine; later resumptions still rebuild independently. Load, import and resume are 5.1–5.9× faster at 500 events and above |
| Medium (performance) | Loading a stored alternative replayed four times: alternative diagnosis and rebuild, a full parent verification, and a separate parent replay to the fork position. | One alternative replay, plus one parent timeline that serves both the full verification and the fork-position lookup |
| Medium (performance) | Forking or comparing a live engine fully re-verified its whole log on every call, and every save of the same engine re-verified everything. | `engineTimeline(engine)` caches a verified timeline per engine and log snapshot. A longer log inherits the verified states of the identical prefix (checked by content), so only new events are replayed. Repeated forks went from about 0.6 s to under 1 ms at 2,000 events, and autosave from about 0.64 s to about 0.03 s |
| Low (performance) | With the fixed default interval of 100, a session of up to 100 events had only one usable checkpoint, so ten random queries cost more than three full replays. | The default interval spreads the checkpoint budget over the session (10–100 events). Timelines also keep their verified tip and the last 4 queried positions |
| Low (design) | `new NavigationEngine()` froze its default initial state without validating it; only supplied states went through `adoptState`. | The default initial state also goes through `adoptState` (validated, copied, frozen), so it is a trusted state like any other |
| Design safeguard | Trusting committed states could have been bypassed by an injected executor. It could insert an object that is frozen at the top level but mutable inside; `deepFreeze` skips such objects, so the state could later change while still trusted. | Only commits made by the built-in executor become trusted. A regression test inserts such an object and confirms that later validation catches the corruption |
| Rejected optimization | Caching the canonical text of shared entries for the digest was about 10% faster on the deep workload, but it retained about 60% more memory per engine (1.8 MiB vs 1.1 MiB at 2,000 events); V8 keeps each cached text's concatenation pieces alive. | Removed; the specialized serializer stays without caches |

Mutation checks for the new safeguards (each mutation applied alone; the full suite run):

| Mutation | Result |
|---|---|
| Trust any frozen state (skip pre-validation) | Caught |
| Trust commits made by injected executors | Caught |
| Skip candidate validation for trusted pre-states | Caught |
| Share an untrusted (frozen) caller state in the candidate | Initially survived; caught after adding the "frozen but untrusted external state" test |
| Hand out the diagnosis engine twice | Caught |
| Reuse an engine timeline after new events | Caught |
| Commit replay steps whose event did not match | Caught |
| Fast digest serializes the wrong field | Caught (46 tests) |
| Copy-on-write disabled for frozen buckets | Caught (155 tests) |
| Skip the full parent verification when loading an alternative | Initially survived; caught after adding the "parent damaged after the fork position" test |
| M6: checkpoint inheritance without the event-content check. M12: checkpoint inheritance without the initial-state check | **Both survive; both are redundant defence in depth, not a reachable defect** (final acceptance gate, evidence below) |

**The two surviving mutations (final acceptance gate).** Both remove a content check in `inheritCheckpoints` (`replay.ts`). That hook copies verified states from an older `ReplayTimeline` into a newer one, but only for the prefix on which both sessions are identical.

- **M6** stops comparing the event records of the prefix.
- **M12** stops comparing the initial states.

Why no test can detect them:

- The hook's only caller is `engineTimeline(engine)`, which pairs an engine's new timeline only with that **same engine's** previous one.
- An engine's initial state is a `readonly` private field.
- Its log is a private, append-only `EventLog` whose events are deep-frozen and never replaced.
- So the compared prefixes are always identical, and neither check can fire through any public API.

Evidence:

1. With both checks instrumented to throw if they would ever reject, the full suite (385 tests at the time) exercised the inheritance path 39 times and the checks fired 0 times.
2. A randomized stress run made 1,050 inheritance calls over 150 engines (mixed and deep workloads, growing in 8 chunks, with forks). The checks fired 0 times, and every incremental timeline query matched an independent one-shot replay.

The genuine gap was elsewhere: nothing pinned the invariant that makes the checks redundant. A new test ("keeps earlier log events and the initial state identical as an engine grows") asserts that earlier log events stay the identical frozen objects and that the initial state is unchanged after later commands. A mutation that rebuilds earlier events in the log view (P1) is caught only by that test.

The checks are kept as cheap protection against future refactoring (for example, if timelines were ever shared between engines). No test-only hook was added to reach them, and no test was weakened.

## Performance notes for Phase 7 (status after Phase 7B)

Status of each item below: **trusted-state registry**: implemented. **Structural sharing**: implemented (shared frozen entries, branches and copy-on-write buckets; tab nodes and histories are still copied). **Single snapshot**: partly implemented (transition snapshots no longer copy records). **Single rebuild for recovery and persistence**: implemented. **Comparison reuse**: implemented for live engines (`engineTimeline`). **Incremental validation and incremental digest**: *not* implemented. The first would weaken the "validate after every action" guarantee; the second would need a new digest algorithm and would change every stored digest. Both are deferred; see [PERFORMANCE.md](PERFORMANCE.md#remaining-bottlenecks). **Log reads**: unchanged.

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
