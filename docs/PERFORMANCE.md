# NavTrace Performance (Phase 7B)

Phase 7B made the engine several times faster without changing command semantics, session formats, digests or stored-data compatibility, and without removing any validation or verification step. This document describes:

- how it was measured;
- what changed and why;
- the before-and-after results;
- the complexity and memory trade-offs;
- what remains slow.

## Benchmark methodology

**Command:** `npm run bench` (`node --expose-gc benchmarks/run.mjs`).

| Option | Effect |
|---|---|
| `--label NAME` | Writes `benchmarks/results/NAME.json` |
| `--quick` | Sizes 100 and 500 only |
| `--no-cold` | Skips the fresh-process samples |
| `--compare A B` | Prints the before-and-after tables used below |

**Code.** The benchmark code is TypeScript (`src/benchmarks/workloads.ts`, `src/benchmarks/suite.ts`), type-checked with the rest of `src/`. Node runs it through its built-in type stripping, and the runner only adds a resolve hook for the sources' extensionless imports. It uses public engine and storage APIs only.

**Workloads.** Deterministic: a seeded mulberry32 PRNG (seed 72025) picks commands, and branch and tab targets are read from the engine's own state. The same seed and length always produce the same session, identified by its final event digest. The comparison confirms that baseline and optimized runs produced identical sessions for every workload.

| Workload | Mix | Final shape at 2,000 events |
|---|---|---|
| `mixed` | 38% VISIT, 14% BACK, 9% FORWARD, 5% OPEN_TAB (≤ 8 tabs), 2% CLOSE_TAB of another tab, 5% SWITCH_TAB, 7% NEXT/PREVIOUS_TAB, 8% RESTORE_BRANCH of the active tab, 6% rejected (invalid URL, unknown tab, unknown branch, unknown type), 6% no-op (same URL, switch to the active tab) | 6 tabs, 207 entries, 37 branches; closing tabs keeps the state bounded |
| `deep` | 60% VISIT, 20% BACK, 10% FORWARD, 10% RESTORE_BRANCH in one tab, never closed | 1 tab, 1,196 entries, 253 branches: the worst case, because per-command cost grows with state size |

Sizes: 100, 500, 1,000 and 2,000 events for both workloads (all operations for `mixed`, the core operations for `deep`), plus 4,000 events of `mixed` for the core operations.

Alternative sessions: each fixture forks its session at the midpoint and runs 50 more commands (seed 72026) in the alternative.

**Runs per measurement.** Warm-up runs (unmeasured), then measured runs:

| Events | Warm-ups | Measured runs |
|---|---:|---:|
| 100 | 3 | 20 |
| 500 | 2 | 10 |
| 1,000 | 1 | 7 |
| 2,000 | 1 | 5 |
| 4,000 | 1 | 3 |

Garbage collection is forced before every run. Each measurement reports the median, minimum, maximum and median absolute deviation (MAD); p90 is reported only with at least 20 runs. Typical MAD was below 2%. All raw samples are in the JSON files.

**Cold and warm.**

- *Cold* operations get fresh inputs before every run: a fresh engine built by dispatching the workload, a fresh `ReplayTimeline` or a fresh database. No cache from an earlier run can help.
- *Warm* operations reuse the same inputs, so caches built during the warm-up runs apply.
- *Fresh-process* samples: 3 separate Node processes per operation at 100 and 1,000 events, each timing one run after building its fixture. Building the fixture already exercises the engine, so these are "first call in a new process" measurements, not fully JIT-cold.

**Memory.** Retained heap is measured after forced garbage collection: the heap delta while keeping the object, median of 3.

**Environment.** Apple M5 (10 cores), 16 GiB, macOS (Darwin 27.2), Node v26.14.0.

- Storage uses **fake-indexeddb**, an in-memory IndexedDB for Node. Storage timings show the engine-side cost of persistence, **not** browser IndexedDB performance, which depends on the browser, disk and record size.
- The machine was otherwise idle except for light editing.

**Baseline.** The baseline was measured on an unmodified export of commit 99a03a0 (Phase 7A), with the same benchmark files, before any production change (`benchmarks/results/baseline.json`). The optimized run used the final code (`benchmarks/results/optimized.json`).

**Regression fixtures.** Before any production change, five records were captured from the unmodified engine into `src/tests/fixtures` (see [Compatibility](#compatibility)):

- three replay sessions;
- an alternative-session record;
- an export document.

## Bottlenecks found by profiling

A CPU profile of the baseline replay (1,500 mixed events) and of the optimized replay (1,000 deep events) showed where the time went. No asymptotic hot spot existed: every cost was a full pass over the state, repeated for every command.

| Cost per command (baseline) | Share |
|---|---|
| `stateDigest`: generic canonical JSON (sorting the keys of every object) plus two FNV passes | ~33% |
| `validateState`, run twice: pre-state and candidate | ~27% |
| `validateTransition`: copied snapshots of both states | ~14% |
| `deepFreeze` of a fully copied candidate | ~10% |
| Clone, event digests, command copies | rest |

On top of that:

- loading, importing, resuming and reopening alternatives replayed twice;
- loading an alternative replayed four times;
- forking, comparing and saving a live engine re-verified its whole history on every call.

Graph and branch queries (well under 1 ms) and IndexedDB work were never significant.

## Optimizations implemented

| # | Optimization | Where | Why it is safe |
|---|---|---|---|
| 1 | **Trusted states skip pre-validation.** A module-private `WeakSet` holds only states the engine committed with its built-in executor (validated, then deep-frozen) or adopted (validated after copying, then deep-frozen). | `engine.ts` | Identity-based: a frozen, JSON-copied or content-identical object is never trusted. Injected-executor commits are never trusted. The candidate is still validated structurally and against the transition rules after **every** action |
| 2 | **Structural sharing.** The candidate for a trusted state shares the frozen entries, entry-map buckets and archived branches, and copies every container a command modifies. | `engine.ts`, `hashMap.ts` | Copy-on-write buckets: frozen buckets are copied before a write. A stray in-place write to a shared record throws, which makes the command `EXECUTION_ERROR`. Untrusted states are still copied in full |
| 3 | **Specialized digest serializer.** Trusted states have exactly the known shape, so their canonical JSON is written directly in sorted-key order. Both FNV passes run in one loop. | `engine.ts`, `digest.ts` | Byte-identical text, so identical digests. A property test compares it with the generic digest on every state of long random sessions, and the pre-optimization fixtures replay with their recorded digests |
| 4 | **Leaner transition validation.** Snapshots reference records read-only instead of copying them, and shared records compare by identity. | `validator.ts` | `deriveExpected` only replaces, adds or removes records in its own copied containers; it never modifies a record. The comparisons are unchanged |
| 5 | **Single-pass recovery and loading.** Verification dispatches each recorded command into a fresh engine with `dispatchIf`, committing only steps whose produced event matches the recording. The first resumption hands out that engine. | `replay.ts`, `recovery.ts` | Public constructor and full transaction only. No supplied state, history or verified flag. The engine is handed out at most once; later resumptions rebuild independently. Partial recovery still needs explicit approval |
| 6 | **Incremental engine timelines.** `engineTimeline(engine)` caches a verified timeline per engine and log snapshot. A longer log inherits verified states only for the identical prefix, compared by full content. | `replay.ts`, `whatIf.ts`, `storage/records.ts` | Every event is still verified by replay, once. Caller-supplied records are never cached |
| 7 | **Timeline density and reuse.** The default checkpoint interval spreads the budget over the session (10–100 events). Each timeline also keeps its verified tip and its 4 most recent query states. | `replay.ts` | All of these states come from this timeline's own verified replay. Explicit intervals behave exactly as before |
| 8 | **One parent verification when loading an alternative.** The same verified timeline serves both the full parent check and the fork-position lookup. | `sessionStore.ts` | The parent is still fully verified before provenance can be `VERIFIED` |

Not implemented, deliberately:

- **Incremental validation:** it would weaken "verify consistency after every action".
- **Incremental digests:** they would need a different digest algorithm and would change every stored digest.
- **Caching the canonical text of shared records:** measured, then rejected, because it retained about 60% more memory per engine for about 10% speed.
- **Bounded eviction of interval checkpoints:** the existing "keep the earliest checkpoints when full" behaviour is tested, and the denser default interval plus the tip and recent states cover the common cases.

## Before and after

### Headline results (2,000 and 4,000 events)

All rows: median wall time per operation under Node, same workloads, before (commit 99a03a0) and after Phase 7B. "Change" is the reduction in median time; "Speedup" is baseline ÷ optimized.

| Operation | Workload | Events | Baseline median (ms) | Optimized median (ms) | Change | Speedup | Runs | Optimized MAD |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| storage.load | mixed | 2,000 | 1,251 | 251 | −80% | 4.98× | 5 | 1.8% |
| storage.import | mixed | 2,000 | 1,262 | 260 | −79% | 4.85× | 5 | 0.3% |
| recovery.resume | mixed | 2,000 | 1,232 | 246 | −80% | 5.01× | 5 | 0.2% |
| recovery.partial-accept | mixed | 2,000 | 728 | 149 | −80% | 4.89× | 5 | 0.1% |
| whatif.open-alternative | mixed | 2,000 | 28.6 | 6.0 | −79% | 4.76× | 5 | 0.8% |
| storage.load-alternative | mixed | 2,000 | 854 | 265 | −69% | 3.23× | 5 | 2.3% |
| replay.verify | mixed | 2,000 | 622 | 246 | −60% | 2.53× | 5 | 0.2% |
| live.dispatch | mixed | 2,000 | 607 | 236 | −61% | 2.56× | 5 | 0.5% |
| storage.save | mixed | 2,000 | 630 | 251 | −60% | 2.50× | 5 | 0.6% |
| storage.update-autosave | mixed | 2,000 | 640 | 26.2 | −96% | 24.42× | 5 | 0.7% |
| whatif.fork-cold | mixed | 2,000 | 625 | 245 | −61% | 2.55× | 5 | 0.3% |
| whatif.fork-warm | mixed | 2,000 | 621 | 0.238 | −100% | 2610.61× | 5 | 4.8% |
| whatif.compare-cold | mixed | 2,000 | 209 | 88.2 | −58% | 2.37× | 5 | 0.4% |
| whatif.compare-warm | mixed | 2,000 | 197 | 0.735 | −100% | 267.63× | 5 | 1.8% |
| timeline.checkpoint-build | mixed | 2,000 | 621 | 247 | −60% | 2.52× | 5 | 0.9% |
| timeline.query-one-shot | mixed | 2,000 | 194 | 83.2 | −57% | 2.33× | 5 | 2.3% |
| timeline.query-warm | mixed | 2,000 | 161 | 19.8 | −88% | 8.13× | 5 | 1.7% |
| graph.all-tabs | mixed | 2,000 | 0.164 | 0.166 | +1% | 0.99× | 5 | 0.6% |
| branch.queries | mixed | 2,000 | 0.311 | 0.330 | +6% | 0.94× | 5 | 6.5% |
| storage.export | mixed | 2,000 | 5.8 | 6.0 | +3% | 0.97× | 5 | 1.0% |
| recovery.resume | deep | 2,000 | 6,631 | 1,280 | −81% | 5.18× | 5 | 0.1% |
| storage.load | deep | 2,000 | 6,733 | 1,287 | −81% | 5.23× | 5 | 0.4% |
| replay.verify | deep | 2,000 | 3,313 | 1,294 | −61% | 2.56× | 5 | 0.5% |
| live.dispatch | deep | 2,000 | 3,387 | 1,286 | −62% | 2.63× | 5 | 0.5% |
| recovery.resume | mixed | 4,000 | 3,521 | 741 | −79% | 4.75× | 3 | 3.2% |
| storage.load | mixed | 4,000 | 3,535 | 692 | −80% | 5.11× | 3 | 0.9% |
| storage.import | mixed | 4,000 | 3,627 | 774 | −79% | 4.68× | 3 | 5.6% |
| replay.verify | mixed | 4,000 | 1,757 | 732 | −58% | 2.40× | 3 | 7.8% |
| live.dispatch | mixed | 4,000 | 1,740 | 698 | −60% | 2.49× | 3 | 2.1% |

**Summary**

- **Load, import, resume and partial recovery: 4.7–5.2× faster** at 2,000 and 4,000 events, about 80% less time. That exceeds the 2× aspirational target, through roughly 2.5× faster replay combined with eliminating the second replay. Loading a 2,000-event single-tab (`deep`) session went from 6.7 s to 1.3 s.
- **Live dispatch, full replay, cold forks and saves: about 2.4–2.6× faster**, from the per-command optimizations alone.
- **Repeated operations on a live engine**: warm forks and comparisons became sub-millisecond (they verified the whole session on every call before), and autosave updates became 14–24× faster at 500–2,000 events (5× at 100). These are cache effects (`engineTimeline`): the first call still costs one replay.
- **Warm timeline queries: 8–22× faster**, thanks to denser default checkpoints plus the tip and recent states.
- **Regressions:** graph and branch queries and export changed by between −5% and +6%, which is within run-to-run noise for sub-millisecond and few-millisecond operations; their code did not change. No operation got measurably slower.

### Cold versus warm

- **Cold** rows rebuild their inputs every run: `*-cold`, `storage.save`, `storage.load`, `storage.import`, `recovery.*`, `replay.*` and `timeline.checkpoint-build`.
- **Warm** rows reuse inputs: `whatif.*-warm`, `timeline.query-warm` and `storage.update-autosave`.

In the baseline, warm and cold forks cost the same, because nothing was reused. Fresh-process samples (first timed call in a new Node process, 3 processes each):

| Operation | Events | Baseline median (ms) | Optimized median (ms) | Speedup | Processes |
|---|---:|---:|---:|---:|---:|
| live.dispatch | 100 | 9.4 | 5.3 | 1.76× | 3 |
| replay.verify | 100 | 10.2 | 6.1 | 1.67× | 3 |
| recovery.resume | 100 | 19.0 | 6.5 | 2.92× | 3 |
| whatif.fork-cold | 100 | 12.4 | 5.7 | 2.17× | 3 |
| whatif.compare-cold | 100 | 13.6 | 6.9 | 1.97× | 3 |
| storage.save | 100 | 11.3 | 6.2 | 1.83× | 3 |
| storage.load | 100 | 19.0 | 7.2 | 2.66× | 3 |
| storage.import | 100 | 30.9 | 10.4 | 2.97× | 3 |
| live.dispatch | 1,000 | 175 | 75.8 | 2.31× | 3 |
| replay.verify | 1,000 | 180 | 84.9 | 2.12× | 3 |
| recovery.resume | 1,000 | 354 | 96.0 | 3.69× | 3 |
| whatif.fork-cold | 1,000 | 176 | 84.0 | 2.09× | 3 |
| whatif.compare-cold | 1,000 | 103 | 50.2 | 2.05× | 3 |
| storage.save | 1,000 | 182 | 85.5 | 2.13× | 3 |
| storage.load | 1,000 | 357 | 90.4 | 3.95× | 3 |
| storage.import | 1,000 | 388 | 100 | 3.86× | 3 |

Fresh-process gains are smaller than steady-state gains at 100 events, because JIT warm-up dominates very short runs.

### Workloads

| Workload | Events | Tabs | Entries | Branches | Final event digest (identical in both runs) |
|---|---:|---:|---:|---:|---|
| mixed | 100 | 8 | 42 | 6 | `5b073e11fdb3b80f` |
| mixed | 500 | 8 | 91 | 17 | `20a730e67a0c388c` |
| mixed | 1,000 | 8 | 84 | 11 | `fcff629437ae1ee2` |
| mixed | 2,000 | 6 | 207 | 37 | `ecc9fa33043bbd49` |
| deep | 100 | 1 | 60 | 14 | `044f43f89df4c1f2` |
| deep | 500 | 1 | 303 | 63 | `0695d02d590bab93` |
| deep | 1,000 | 1 | 603 | 126 | `21746ba361c636f1` |
| deep | 2,000 | 1 | 1196 | 253 | `da393d2bd2a47cc9` |
| mixed | 4,000 | 6 | 179 | 42 | `f2181adb36ac7749` |

### Full results

Every measurement (also printed by `npm run bench -- --compare baseline optimized`):

| Operation | Workload | Events | Baseline median (ms) | Optimized median (ms) | Change | Speedup | Runs | Optimized MAD |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| live.dispatch | mixed | 100 | 8.0 | 4.0 | −50% | 2.00× | 20 | 2.5% |
| replay.verify | mixed | 100 | 8.3 | 4.3 | −47% | 1.90× | 20 | 2.5% |
| timeline.query-one-shot | mixed | 100 | 2.9 | 1.6 | −44% | 1.80× | 20 | 2.3% |
| timeline.checkpoint-build | mixed | 100 | 8.1 | 4.3 | −47% | 1.88× | 20 | 1.9% |
| timeline.query-warm | mixed | 100 | 28.4 | 1.4 | −95% | 20.00× | 20 | 1.7% |
| graph.all-tabs | mixed | 100 | 0.044 | 0.043 | −2% | 1.02× | 20 | 6.1% |
| branch.queries | mixed | 100 | 0.055 | 0.056 | +2% | 0.98× | 20 | 2.6% |
| recovery.diagnose | mixed | 100 | 7.9 | 4.4 | −45% | 1.81× | 20 | 0.8% |
| recovery.resume | mixed | 100 | 15.3 | 4.5 | −71% | 3.44× | 20 | 2.8% |
| recovery.partial-accept | mixed | 100 | 9.7 | 2.9 | −70% | 3.32× | 20 | 1.9% |
| whatif.fork-cold | mixed | 100 | 10.4 | 4.4 | −57% | 2.34× | 20 | 1.3% |
| whatif.fork-warm | mixed | 100 | 10.3 | 0.076 | −99% | 135.75× | 20 | 5.6% |
| whatif.compare-cold | mixed | 100 | 11.6 | 4.7 | −59% | 2.45× | 20 | 0.7% |
| whatif.compare-warm | mixed | 100 | 5.9 | 0.228 | −96% | 26.02× | 20 | 3.6% |
| whatif.open-alternative | mixed | 100 | 11.9 | 2.9 | −75% | 4.06× | 20 | 1.5% |
| storage.save | mixed | 100 | 9.3 | 4.7 | −49% | 1.96× | 20 | 1.4% |
| storage.update-autosave | mixed | 100 | 11.2 | 2.2 | −81% | 5.15× | 20 | 1.1% |
| storage.load | mixed | 100 | 17.0 | 4.5 | −73% | 3.77× | 20 | 1.0% |
| storage.load-alternative | mixed | 100 | 24.0 | 7.6 | −68% | 3.15× | 20 | 1.7% |
| storage.export | mixed | 100 | 0.623 | 0.607 | −3% | 1.03× | 20 | 4.6% |
| storage.import | mixed | 100 | 29.5 | 8.0 | −73% | 3.69× | 20 | 0.9% |
| live.dispatch | mixed | 500 | 91.4 | 37.4 | −59% | 2.44× | 10 | 0.3% |
| replay.verify | mixed | 500 | 94.1 | 39.7 | −58% | 2.37× | 10 | 0.5% |
| timeline.query-one-shot | mixed | 500 | 35.2 | 16.0 | −54% | 2.20× | 10 | 0.5% |
| timeline.checkpoint-build | mixed | 500 | 97.3 | 39.6 | −59% | 2.46× | 10 | 0.5% |
| timeline.query-warm | mixed | 500 | 82.0 | 3.8 | −95% | 21.75× | 10 | 1.8% |
| graph.all-tabs | mixed | 500 | 0.083 | 0.084 | +1% | 0.99× | 10 | 3.0% |
| branch.queries | mixed | 500 | 0.082 | 0.084 | +2% | 0.98× | 10 | 2.2% |
| recovery.diagnose | mixed | 500 | 95.2 | 39.6 | −58% | 2.41× | 10 | 0.5% |
| recovery.resume | mixed | 500 | 188 | 39.8 | −79% | 4.73× | 10 | 0.4% |
| recovery.partial-accept | mixed | 500 | 125 | 27.2 | −78% | 4.62× | 10 | 0.6% |
| whatif.fork-cold | mixed | 500 | 105 | 39.7 | −62% | 2.65× | 10 | 0.9% |
| whatif.fork-warm | mixed | 500 | 106 | 0.180 | −100% | 586.82× | 10 | 2.9% |
| whatif.compare-cold | mixed | 500 | 57.0 | 21.2 | −63% | 2.68× | 10 | 0.4% |
| whatif.compare-warm | mixed | 500 | 45.8 | 0.540 | −99% | 84.68× | 10 | 1.2% |
| whatif.open-alternative | mixed | 500 | 23.6 | 5.3 | −77% | 4.43× | 10 | 1.2% |
| storage.save | mixed | 500 | 96.6 | 40.6 | −58% | 2.38× | 10 | 0.5% |
| storage.update-autosave | mixed | 500 | 101 | 7.3 | −93% | 13.90× | 10 | 0.6% |
| storage.load | mixed | 500 | 190 | 40.3 | −79% | 4.71× | 10 | 0.5% |
| storage.load-alternative | mixed | 500 | 153 | 47.7 | −69% | 3.20× | 10 | 3.7% |
| storage.export | mixed | 500 | 1.8 | 1.7 | −5% | 1.06× | 10 | 1.1% |
| storage.import | mixed | 500 | 212 | 47.1 | −78% | 4.50× | 10 | 1.3% |
| live.dispatch | mixed | 1,000 | 186 | 74.1 | −60% | 2.51× | 7 | 0.1% |
| replay.verify | mixed | 1,000 | 194 | 79.5 | −59% | 2.44× | 7 | 0.4% |
| timeline.query-one-shot | mixed | 1,000 | 97.7 | 40.5 | −59% | 2.41× | 7 | 0.7% |
| timeline.checkpoint-build | mixed | 1,000 | 194 | 79.1 | −59% | 2.45× | 7 | 0.6% |
| timeline.query-warm | mixed | 1,000 | 80.7 | 6.1 | −92% | 13.30× | 7 | 1.6% |
| graph.all-tabs | mixed | 1,000 | 0.071 | 0.068 | −5% | 1.05× | 7 | 4.2% |
| branch.queries | mixed | 1,000 | 0.093 | 0.094 | +1% | 0.99× | 7 | 0.9% |
| recovery.diagnose | mixed | 1,000 | 193 | 79.2 | −59% | 2.44× | 7 | 0.5% |
| recovery.resume | mixed | 1,000 | 382 | 78.9 | −79% | 4.84× | 7 | 0.3% |
| recovery.partial-accept | mixed | 1,000 | 277 | 58.1 | −79% | 4.76× | 7 | 0.4% |
| whatif.fork-cold | mixed | 1,000 | 194 | 79.2 | −59% | 2.45× | 7 | 0.4% |
| whatif.fork-warm | mixed | 1,000 | 194 | 0.225 | −100% | 859.65× | 7 | 4.9% |
| whatif.compare-cold | mixed | 1,000 | 112 | 47.2 | −58% | 2.38× | 7 | 0.2% |
| whatif.compare-warm | mixed | 1,000 | 97.8 | 0.605 | −99% | 161.60× | 7 | 3.3% |
| whatif.open-alternative | mixed | 1,000 | 28.0 | 6.1 | −78% | 4.61× | 7 | 0.4% |
| storage.save | mixed | 1,000 | 195 | 81.4 | −58% | 2.40× | 7 | 0.3% |
| storage.update-autosave | mixed | 1,000 | 203 | 13.1 | −94% | 15.49× | 7 | 1.1% |
| storage.load | mixed | 1,000 | 382 | 80.8 | −79% | 4.73× | 7 | 0.3% |
| storage.load-alternative | mixed | 1,000 | 318 | 87.1 | −73% | 3.65× | 7 | 0.2% |
| storage.export | mixed | 1,000 | 3.1 | 3.2 | +0% | 1.00× | 7 | 1.3% |
| storage.import | mixed | 1,000 | 412 | 89.2 | −78% | 4.62× | 7 | 0.6% |
| live.dispatch | mixed | 2,000 | 607 | 236 | −61% | 2.56× | 5 | 0.5% |
| replay.verify | mixed | 2,000 | 622 | 246 | −60% | 2.53× | 5 | 0.2% |
| timeline.query-one-shot | mixed | 2,000 | 194 | 83.2 | −57% | 2.33× | 5 | 2.3% |
| timeline.checkpoint-build | mixed | 2,000 | 621 | 247 | −60% | 2.52× | 5 | 0.9% |
| timeline.query-warm | mixed | 2,000 | 161 | 19.8 | −88% | 8.13× | 5 | 1.7% |
| graph.all-tabs | mixed | 2,000 | 0.164 | 0.166 | +1% | 0.99× | 5 | 0.6% |
| branch.queries | mixed | 2,000 | 0.311 | 0.330 | +6% | 0.94× | 5 | 6.5% |
| recovery.diagnose | mixed | 2,000 | 621 | 246 | −60% | 2.52× | 5 | 0.4% |
| recovery.resume | mixed | 2,000 | 1,232 | 246 | −80% | 5.01× | 5 | 0.2% |
| recovery.partial-accept | mixed | 2,000 | 728 | 149 | −80% | 4.89× | 5 | 0.1% |
| whatif.fork-cold | mixed | 2,000 | 625 | 245 | −61% | 2.55× | 5 | 0.3% |
| whatif.fork-warm | mixed | 2,000 | 621 | 0.238 | −100% | 2610.61× | 5 | 4.8% |
| whatif.compare-cold | mixed | 2,000 | 209 | 88.2 | −58% | 2.37× | 5 | 0.4% |
| whatif.compare-warm | mixed | 2,000 | 197 | 0.735 | −100% | 267.63× | 5 | 1.8% |
| whatif.open-alternative | mixed | 2,000 | 28.6 | 6.0 | −79% | 4.76× | 5 | 0.8% |
| storage.save | mixed | 2,000 | 630 | 251 | −60% | 2.50× | 5 | 0.6% |
| storage.update-autosave | mixed | 2,000 | 640 | 26.2 | −96% | 24.42× | 5 | 0.7% |
| storage.load | mixed | 2,000 | 1,251 | 251 | −80% | 4.98× | 5 | 1.8% |
| storage.load-alternative | mixed | 2,000 | 854 | 265 | −69% | 3.23× | 5 | 2.3% |
| storage.export | mixed | 2,000 | 5.8 | 6.0 | +3% | 0.97× | 5 | 1.0% |
| storage.import | mixed | 2,000 | 1,262 | 260 | −79% | 4.85× | 5 | 0.3% |
| live.dispatch | deep | 100 | 9.8 | 4.1 | −58% | 2.37× | 20 | 0.8% |
| replay.verify | deep | 100 | 10.6 | 4.8 | −55% | 2.20× | 20 | 1.7% |
| recovery.resume | deep | 100 | 20.3 | 4.8 | −76% | 4.20× | 20 | 1.3% |
| storage.load | deep | 100 | 20.5 | 5.1 | −75% | 4.01× | 20 | 1.6% |
| live.dispatch | deep | 500 | 208 | 81.1 | −61% | 2.56× | 10 | 0.2% |
| replay.verify | deep | 500 | 211 | 86.7 | −59% | 2.43× | 10 | 1.1% |
| recovery.resume | deep | 500 | 422 | 88.2 | −79% | 4.78× | 10 | 2.8% |
| storage.load | deep | 500 | 422 | 84.8 | −80% | 4.98× | 10 | 0.9% |
| live.dispatch | deep | 1,000 | 828 | 324 | −61% | 2.56× | 7 | 0.6% |
| replay.verify | deep | 1,000 | 834 | 326 | −61% | 2.56× | 7 | 0.9% |
| recovery.resume | deep | 1,000 | 1,668 | 324 | −81% | 5.15× | 7 | 0.3% |
| storage.load | deep | 1,000 | 1,661 | 324 | −80% | 5.12× | 7 | 0.4% |
| live.dispatch | deep | 2,000 | 3,387 | 1,286 | −62% | 2.63× | 5 | 0.5% |
| replay.verify | deep | 2,000 | 3,313 | 1,294 | −61% | 2.56× | 5 | 0.5% |
| recovery.resume | deep | 2,000 | 6,631 | 1,280 | −81% | 5.18× | 5 | 0.1% |
| storage.load | deep | 2,000 | 6,733 | 1,287 | −81% | 5.23× | 5 | 0.4% |
| live.dispatch | mixed | 4,000 | 1,740 | 698 | −60% | 2.49× | 3 | 2.1% |
| replay.verify | mixed | 4,000 | 1,757 | 732 | −58% | 2.40× | 3 | 7.8% |
| recovery.resume | mixed | 4,000 | 3,521 | 741 | −79% | 4.75× | 3 | 3.2% |
| storage.load | mixed | 4,000 | 3,535 | 692 | −80% | 5.11× | 3 | 0.9% |
| storage.import | mixed | 4,000 | 3,627 | 774 | −79% | 4.68× | 3 | 5.6% |

## Complexity after Phase 7B

S = state size, E = entries, T = tabs, L = live history entries, Bk = entry-map buckets, B = branches, N = events, k = position, Δ = events added since a live engine was last verified.

| Operation | Before | After | Notes |
|---|---|---|---|
| Pre-state validation | O(S) | O(1) for trusted states, O(S) otherwise | WeakSet lookup |
| Candidate construction | O(S) deep copy | O(T + L + Bk + B) pointer and small-array copies | Copy-on-write buckets: O(bucket length) per write |
| Candidate validation | O(S) | O(S) | Unchanged on purpose |
| Transition validation | O(S) with record copies | O(S) without record copies | Same checks |
| Deep freeze | O(S) | O(T + L + Bk + changed records) | Shared parts are already frozen |
| State digest | O(S log S) generic | O(E log E) sort plus one O(S) text pass | Identical output |
| **Per command** | **O(S log S)** | **O(S log S)**, lower constants | The O(S) validation and digest passes remain |
| Full replay or diagnosis | O(N · S log S) | O(N · S log S) | S grows with N, so O(N² log N) worst case |
| Resume / load / import | 2 × replay | 1 × replay | First resumption per result |
| Load an alternative | ≈ 2 × alternative + 2 × parent replays | 1 × alternative + 1 × parent replay | |
| Fork or compare a live engine | 1 full replay per call | 1 full replay per engine, then O(Δ · S log S) | `engineTimeline`, plus O(N) record reading when the log grew |
| Save / update the same live engine | 1 full replay per call | O(Δ · S log S) plus O(N) record copying | |
| Timeline query | ≤ 99 events from a checkpoint | ≤ interval − 1 events (≤ 9 for short sessions), 0 for repeated positions | |

None of these operations is constant-time or linear in the number of events. Per-command cost remains proportional to state size; the benchmark confirms it, because the `deep` workload's per-event cost grows with its entry count.

## Memory

Retained heap after forced garbage collection (median of 3 samples):

| Probe | Workload | Events | Baseline retained (KiB) | Optimized retained (KiB) | Change |
|---|---|---:|---:|---:|---:|
| engine | mixed | 1,000 | 457 | 467 | +2% |
| timeline-verified | mixed | 1,000 | 708 | 970 | +37% |
| diagnosis-result | mixed | 1,000 | 472 | 489 | +4% |
| resumed-engine | mixed | 1,000 | 922 | 488 | −47% |
| engine | mixed | 2,000 | 894 | 916 | +3% |
| timeline-verified | mixed | 2,000 | 1,650 | 1,709 | +4% |
| diagnosis-result | mixed | 2,000 | 954 | 982 | +3% |
| resumed-engine | mixed | 2,000 | 1,850 | 982 | −47% |
| engine | deep | 2,000 | 1,113 | 1,244 | +12% |
| timeline-verified | deep | 2,000 | 3,807 | 2,512 | −34% |
| diagnosis-result | deep | 2,000 | 1,187 | 1,318 | +11% |
| resumed-engine | deep | 2,000 | 2,291 | 1,319 | −42% |

Probes:

- **engine**: an engine after all workload commands.
- **timeline-verified**: a `ReplayTimeline` after `verify()`, with its default checkpoints.
- **diagnosis-result**: a HEALTHY `diagnoseSession` result.
- **resumed-engine**: `resumeSession`'s engine plus its recovery result.

Trade-offs:

- **Engines and diagnosis results retain 2–12% more.** The state representation is the same size. The difference comes from structural sharing: a committed state keeps bucket arrays created by copy-on-write and by resizes, which carry some spare capacity. A diagnosis result now also holds the engine built during verification until it is resumed.
- **A resumed session retains about 47% less.** The returned engine *is* the diagnosis engine, so their states and events are shared rather than duplicated by a rebuild.
- **Timelines.**
  - The denser default stores more checkpoints for mid-size sessions: 63 instead of 11 at 1,000 events. Each now costs only its own containers, because entries, buckets and branches are shared.
  - Net result: +37% at 1,000 mixed events, +4% at 2,000, and −34% for the 2,000-event deep session, where full-copy checkpoints were expensive.
  - Bound: at most `maxCheckpoints` (64) + 5 states per timeline.
- **`engineTimeline` caching** keeps one verified timeline per live engine, held weakly: it is released with the engine and replaced when the log grows. Forking or comparing a live engine therefore holds roughly one extra timeline (the `timeline-verified` figure) for as long as that engine lives.
- **Rejected for memory:** caching the canonical text of shared records for the digest. It was about 10% faster on the deep workload, but engines retained about 60% more (1,833–1,985 KiB vs 1,249 KiB at 2,000 deep events) because V8 keeps each concatenated string's pieces alive.

## Remaining bottlenecks

Share of total profile time in the final optimized code (resume and replay of 1,000 deep events):

- the state digest: 39%, of which about 20% is the key sort and string assembly and 14% the FNV pass over the full canonical text. The FNV pass is inherent to the digest format.
- candidate structural validation: 32%. This is the per-action guarantee, kept whole.
- transition validation: 14%.
- deep freezing: 2%, down from about 10%.
- garbage collection: 3%.

Each remaining cost is either a guarantee the specification requires or a consequence of the digest format.

Further gains would need one of three changes, each deferred because it trades away guarantees or compatibility:

- **Incremental validation:** re-check only the touched tab, the archive tail and the counters, with periodic full validation.
- **An incremental digest:** per-record hashes combined, for example, in a Merkle structure. This is a new digest version that would invalidate every stored digest and every existing session record, so it needs a format version bump and migration.
- **Off-main-thread execution in the frontend** (see [ENGINE_API.md](ENGINE_API.md#known-expensive-operations-and-main-thread-guidance)). This needs no engine change.

Other known costs:

- Reading `engine.log` after an append copies it: O(N).
- `engineTimeline` re-reads the whole log, O(N) JSON checks, whenever the engine grew. This is cheap next to replay, but not free.
- The checkpoint budget is counted in states, not bytes.

## Reliability guarantees retained

- Every committed state is validated structurally and against the command's transition rules. Rejected and no-op commands keep the identical state object.
- Externally supplied, imported, JSON-copied, frozen or hand-made states are fully validated (tests: "fully validates a deep-frozen but invalid external state", "never trusts a state committed through an injected executor").
- Committed states, historical states, checkpoints and audit events never change after later commands (property test over long random sessions). Parents, alternatives and independently resumed engines share no mutable state.
- Replay verifies every event of every session it is given. Imported and stored records are fully verified on every import and load; no verification result is cached for them.
- Partial recovery still requires `{ acceptHistoryLoss: true, verifiedPosition }`. Damaged records are never modified or discarded.
- IndexedDB writes are still atomic, with the same revision checks, import limits and all-or-nothing imports.
- Digests are unchanged and remain non-cryptographic: they detect accidental divergence, not deliberate tampering.

## Compatibility

`src/tests/compatibility.test.ts` uses records captured from the unmodified Phase 7A engine (commit 99a03a0):

- a 20-event scripted session covering all nine commands, no-ops, rejections and malformed input;
- a 160-event `mixed` session;
- a 120-event `deep` session;
- an alternative-session record;
- an export document with a parent and an alternative.

The same file passed against the unmodified engine before any optimization, and passes now. It verifies the following:

- every recorded event digest, final event digest and final state digest replays identically;
- re-dispatching the commands regenerates byte-identical sessions;
- the records resume and re-capture byte-identically, answer historical queries with the recorded per-event digests, and recover partially when modified;
- the alternative reopens with `VERIFIED` provenance and the same fingerprint;
- the export imports and re-exports unchanged.

No session format, semantics version, digest algorithm or storage schema changed.

## Limitations of these measurements

- One machine, one Node version, synchronous single-threaded execution. Absolute numbers will differ elsewhere; ratios are more portable.
- Storage numbers come from fake-indexeddb. Real browsers add IndexedDB I/O and structured-clone costs that were not measured. Browser testing is still required.
- Cold samples are "first call in a fresh process after fixture construction", not a true JIT-cold start.
- Memory figures are retained heap from `process.memoryUsage()` after forced GC. They are approximate, especially for small objects.
