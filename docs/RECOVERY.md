# NavTrace Self-Healing and Recovery Engine

Status: Phase 5. Engine only: no UI, persistence or import/export. Code is in `src/engine/recovery.ts` and `src/types/recovery.ts`, with prefix verification in `src/engine/replay.ts`. Test-only fault injection is in `src/tests/support/faults.ts`.

## Recovery model

| Situation | Who handles it | Result |
|---|---|---|
| A command produces an invalid candidate state | The transaction pipeline (unchanged since Phase 1) | The command is rejected with `INVARIANT_VIOLATION`; the state never changes |
| A supplied current-state snapshot is damaged (broken links, missing entries, cycles, bad counters…) | `diagnoseSession` + the structural validator | `FULLY_RECOVERED` if the session verifies |
| A snapshot is structurally valid but disagrees with the verified history | `diagnoseSession`: field-by-field comparison with the replayed state | `FULLY_RECOVERED` (`DIVERGED_FROM_HISTORY`) |
| Corrupted, missing, duplicated or reordered events | Prefix verification (the replay verifier) | `PARTIAL_RECOVERY_AVAILABLE` |
| Footer metadata (`eventCount`, `finalEventDigest`) is inconsistent, but every present event verifies | Prefix verification | `PARTIAL_RECOVERY_AVAILABLE`, scope `ENVELOPE` |
| Invalid initial state, initial digest mismatch, unsupported version, not a session | Prefix verification | `UNRECOVERABLE` |

Nothing weakens existing guarantees:

- the engine constructor still refuses invalid states;
- committed states stay frozen;
- strict replay (`replaySession`, `ReplayTimeline`) still rejects any inconsistent record outright.

## Architecture

```
diagnoseSession(session, { currentState? })
  ├─ verifySessionPrefix(session)          replay.ts: the same per-event verifier as strict replay
  │    ├─ strict: format, versions, initial state (adoptState), initial digest   → otherwise UNRECOVERABLE
  │    ├─ events verified in order, stop at the first failure                    → verified prefix
  │    └─ footer checked separately (eventCount, finalEventDigest)
  ├─ validateState(currentState)           validator.ts: structural violations of the snapshot
  └─ field-by-field comparison of the snapshot with the verified state (canonical content, not checksums)
       → RecoveryResult (deep-frozen, registered in a module-private WeakMap)

resumeRecovered(result) / acceptPartialRecovery(result, approval)
  ├─ first time: the engine built during diagnosis (already at the verified prefix)
  └─ later times: new NavigationEngine(verifiedInitialState) + dispatch(each verified command)
       → identical log, seq numbers, digest chain, counters and state (each rebuilt event is compared)
```

**Single pass (Phase 7B).** Diagnosis verifies the session by dispatching every recorded command into a fresh engine with `NavigationEngine.dispatchIf`. The engine computes each step from its own state; the step is committed only if the produced event matches the recorded event field by field, including the chained digest. The engine therefore always stands exactly at the verified prefix. It is built only through the public constructor and full transaction pipeline, with no privileged path, no supplied state or history, and no "verified" flag.

- The engine is kept privately with the result (in the module-private `WeakMap`) and handed out by the first `resumeRecovered` or `acceptPartialRecovery`, then released.
- Every later resumption of the same result rebuilds an independent engine through `dispatch`, comparing each event (`REBUILD_DIVERGED`), as before. No engine is ever handed out twice.
- Loading, importing and reopening alternatives therefore cost one replay instead of two.

**Why there is no privileged rebuild.** The engine has no way to accept an existing history, and adding one would open a path around validation. Re-executing the verified commands through the full transaction reproduces the identical events.

**Why results cannot be forged.** Resumption only accepts objects returned by `diagnoseSession`, which records each of them in a `WeakMap` private to `recovery.ts`. A JSON copy, a spread copy or a hand-written object is refused (`NOT_A_RECOVERY_RESULT`). There is no "verified" flag anywhere for a caller to set.

**Checkpoints.** Recovery uses one full sequential verification pass from position 0 and does not use `ReplayTimeline` checkpoints. A single pass gains nothing from checkpoints, which only pay off for repeated random-position queries. Reusing a timeline's checkpoints would also tie recovery to a cache built for a possibly different record. Recovery therefore never reuses checkpoints across records. A trusted checkpoint would have to come from verified replay of the same immutable prefix, which is exactly what this pass performs.

## Outcomes

| Status | Prerequisites | Guarantees | Next step |
|---|---|---|---|
| `HEALTHY` | Every event and the footer verify; no snapshot, or the snapshot equals the verified state | `verifiedState` is the verified final state; all history is preserved | Optional `resumeRecovered` (`RESUME_SESSION`) |
| `FULLY_RECOVERED` | As above, but the snapshot is structurally invalid (`STRUCTURALLY_INVALID`) or diverged (`DIVERGED_FROM_HISTORY`) | `verifiedState` replaces the snapshot; every event, tab, entry, branch and counter is preserved | `resumeRecovered` (no approval needed); the snapshot itself is never repaired in place |
| `PARTIAL_RECOVERY_AVAILABLE` | Initial state and versions verify; the event log fails at event k + 1, *or* every event verifies but the footer is inconsistent | `verifiedState` is the state after the k verified events; `unverifiedEvents` holds independent copies of the rest | **Explicit approval** with `acceptPartialRecovery`. It is a *proposal*, never a live session |
| `UNRECOVERABLE` | The format, version, initial state or initial digest cannot be verified | Nothing is trusted: `verifiedState` is null and no option is offered | None. The source data needed for recovery is unavailable |

## Recovery report

`result.report` is deterministic, JSON-compatible and free of timestamps and random IDs. It contains:

- `status`;
- `failure: { scope, code, message, position }` (`scope` is one of `CURRENT_STATE`, `EVENT`, `ENVELOPE`, `INITIAL_STATE`, `SESSION_FORMAT`);
- `session`: `eventsPresent`, `verifiedEvents`, `lastVerifiedPosition`, `unverifiedEvents`, `firstFailingPosition`, plus the underlying `replayFailure` and `footerFailure`;
- `currentState`:
  - `supplied`;
  - `structuralViolations` (from the validator);
  - `corruptionKinds` (`TAB_LINKS`, `ACTIVE_TAB`, `ENTRIES`, `HISTORY`, `ANCESTRY`, `NAVIGATION_CYCLE`, `BRANCHES`, `COUNTERS`, `STRUCTURE`);
  - `matchesVerifiedState`;
  - `differences` (e.g. `counters`, `tabs.tab-2`, `entries.entry-17`, `archive`);
- `historyPreserved`, `requiresApproval`, `options`;
- `decisions` and `limitations`: human-readable, deterministic sentences.

Recovery never writes to the navigation event log, and historical events are never altered to record a recovery. The report is separate data.

## Partial recovery

- **Stops at the first failure.** Verification stops at the first unverifiable event; missing, duplicated, reordered or corrupted events are never skipped. Reported:
  - first failing position (`k + 1`);
  - last verified position (`k`);
  - the verified prefix (via the continuation) and its state;
  - the unverified suffix (`unverifiedEvents`: `{ index, record (frozen JSON copy, or null if not JSON data), representable }`);
  - the potential loss.
- **Envelope-only failures are separate.** If every present event verifies but `eventCount` or `finalEventDigest` disagrees, the scope is `ENVELOPE`, `replayFailure` is null and `unverifiedEvents` is empty. Every present event is trustworthy, but completeness cannot be confirmed: events may be missing from the end and cannot be reconstructed.
- **Approval is required.** A continuation needs `acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: k })`. The position must restate the reviewed result, so approval cannot be applied to a different proposal by mistake. The continuation contains events `1..k`; its next event is `k + 1`. The unverified events are returned with it, and the original record is never modified, frozen, truncated or overwritten. No events are fabricated.
- **Truncated sessions are never resumed automatically.** `resumeSession` and `resumeRecovered` refuse partial results (`APPROVAL_REQUIRED`).

## Session resumption

A resumed engine (`resumeRecovered`, `resumeSession`, or the engine inside an accepted partial recovery) has:

- the original `initialState` and `initialStateDigest`;
- every verified event with its original `seq`, `commandDigest` and `eventDigest` chain;
- the verified state, including tabs, entries, branches and all identifier counters.

The next `dispatch` continues the sequence and the chain. `captureSession(resumed)` equals the original session (or its verified prefix), and stays verifiable after further commands. A resumed engine behaves identically to an uninterrupted engine for the same subsequent commands: same events, same states.

## API

```ts
import { diagnoseSession, resumeRecovered, resumeSession, acceptPartialRecovery, RecoveryError } from './engine/recovery'
import { captureSession } from './engine/replay'

// 1. A client reloads with a stored session and the state it believed it had.
const result = diagnoseSession(storedSession, { currentState: storedState })

switch (result.status) {
  case 'HEALTHY':
  case 'FULLY_RECOVERED': {
    const engine = resumeRecovered(result)        // full history kept; next seq = eventCount + 1
    break
  }
  case 'PARTIAL_RECOVERY_AVAILABLE': {
    // Show result.report (decisions, limitations, unverified count) and ask the user.
    const accepted = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: result.verifiedPosition })
    const engine = accepted.engine                // events 1..k; accepted.unverifiedEvents kept for the user
    break
  }
  case 'UNRECOVERABLE':
    // result.report.failure explains why; start a new session.
    break
}

// Shortcut for a session expected to be intact (no snapshot): resumes only if HEALTHY.
const resumed = resumeSession(storedSession)      // { ok: true, engine, recovery } | { ok: false, recovery }
```

`RecoveryError` codes cover misuse:

- `NOT_A_RECOVERY_RESULT`: forged or copied result;
- `APPROVAL_REQUIRED`;
- `APPROVAL_MISMATCH`;
- `NOT_PARTIAL`;
- `UNRECOVERABLE`;
- `REBUILD_DIVERGED`: an internal invariant; never observed.

## Fault injection (test-only)

`src/tests/support/faults.ts` provides two kinds of injection:

- **`injectStateFault(state, fault)`** returns a corrupted independent copy (`cloneState` or a fresh engine):
  - `BROKEN_TAB_LINK`, `MISSING_ACTIVE_TAB`, `MISSING_ENTRY`;
  - `INVALID_COUNTER`, `ANCESTRY_CYCLE`, `HISTORY_STACK`, `BRANCH_REFERENCE`;
  - `VALID_BUT_WRONG`: structurally valid but not what the history produces.
- **`injectSessionFault(session, fault, index)`** returns a corrupted JSON copy plus the conclusion recovery must reach:
  - event faults: `OUTCOME`, `STATE_DIGEST_AFTER`, `COMMAND`, `MISSING_EVENT`, `DUPLICATE_EVENT`, `REORDERED_EVENTS`;
  - footer faults: `TRUNCATED`, `EVENT_COUNT`, `FINAL_DIGEST`;
  - unrecoverable faults: `INITIAL_STATE`, `INITIAL_DIGEST`, `VERSION`, `NOT_A_SESSION`.

These live in test support only. There is no production API that bypasses validation, private fields or immutability, and live engine state is never mutated.

## Verification guarantees and limitations

- **Content, not just checksums.** States are compared field by field (canonical content), and replay compares every event field directly. Checksums are additional evidence.
- **Checksums are non-cryptographic** (two correlated 32-bit FNV-1a passes). They are not tamper-proof and prove nothing about authenticity. A session rewritten consistently (commands and every later digest) verifies as a valid session of the rewritten commands. Recovery targets accidental corruption and detectable inconsistency, not deliberate tampering.
- **No promises without source data.** Recovery needs a supported record whose initial state verifies; otherwise the result is `UNRECOVERABLE`. Events after the first failure are not individually verified, even if some are genuine.
- **The snapshot is replaced, not merged.** Changes in a snapshot that are not in the event log are lost.

## Complexity (measured)

Notation: N = events, S = state size.

| Operation | Cost |
|---|---|
| `diagnoseSession` | One verification pass: O(N · S log S), the same as strict replay. Plus O(session size) JSON copying, and O(S) validation and comparison of a snapshot |
| Partial diagnosis failing at k | O(k · S log S) |
| `resumeRecovered` / `acceptPartialRecovery` | First call per result: O(1) (reuses the diagnosis engine). Later calls: one more replay, O(k · S log S) |
| Memory | Diagnosis JSON-copies the record (O(session size)). A result keeps the verified events (re-produced, frozen; needed for resumption) and the verified state; intermediate states are not retained. Unverified events are JSON-copied (O(suffix size)) |

Measured before Phase 7B (Node 26, median of 3 runs, deterministic command mix with restorations; indicative only). Current before-and-after measurements are in [PERFORMANCE.md](PERFORMANCE.md):

| Events | Strict replay | Diagnose (healthy) | Diagnose (damaged snapshot) | Resume | Diagnose (corrupted at the middle event) | Accept partial |
|---|---|---|---|---|---|---|
| 500 | 188 ms | 172 ms | 175 ms | 171 ms | 48 ms | 46 ms |
| 1,000 | 686 ms | 683 ms | 762 ms | 763 ms | 196 ms | 192 ms |
| 2,000 | 3.1 s | 3.1 s | 3.2 s | 3.2 s | 789 ms | 771 ms |

Sizes at 2,000 events:

- session JSON: 785 KiB;
- final state JSON: 159 KiB;
- report: 1.5 KiB;
- unverified half of the log: 437 KiB.

Recovery is neither constant-time nor linear: it inherits the engine's state-size-dependent per-command cost. Phase 7B removed the second replay (see "Single pass" above) and reduced the per-command constant factors; see [PERFORMANCE.md](PERFORMANCE.md).

## Future integration

- **Persistence (later phase).** Store `captureSession(engine)` (and optionally `engine.state`). On load, call `diagnoseSession(stored, { currentState })` and branch on `status`. Every input is JSON-compatible.
- **Frontend (later phase).** Show `report.decisions` and `report.limitations`, ask for approval only when `requiresApproval` is true, and display `unverifiedEvents` so nothing is hidden from the user.

## Alternative sessions (Phase 6)

Recovery applies to alternative sessions unchanged: `diagnoseSession(record.session, …)` and `resumeRecovered` keep the alternative's own history. `openAlternativeSession` (in [WHAT_IF.md](WHAT_IF.md)) combines them with lineage validation and optional provenance verification. Partial recovery of an alternative remains an explicit `acceptPartialRecovery` on `record.session`.
