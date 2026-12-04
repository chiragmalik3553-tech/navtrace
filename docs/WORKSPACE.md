# NavTrace Workspace (Phase 9B)

The approved dashboard runs at `/app` and is connected to the real NavTrace engine. Every command goes through the engine's dispatcher. Every number, graph, validation result, recovery outcome and comparison on screen comes from the engine, replay, recovery, what-if or storage APIs. There is no mock adapter, simulated result or hard-coded success state in the shipped code.

## Contents

- [Structure](#structure)
- [The engine adapter](#the-engine-adapter)
- [Feature mapping](#feature-mapping)
- [Guided demo](#guided-demo)
- [Persistence](#persistence)
- [Changes made to the approved handoff](#changes-made-to-the-approved-handoff)
- [Browser verification](#browser-verification)
- [Tests](#tests)
- [Known limitations](#known-limitations)

## Structure

```
src/app/WorkspaceRoute.tsx        lazy route for /app; creates the single EngineAdapter
src/features/workspace/           the approved dashboard (handoff `navtrace-workspace/src/`, without prototype/)
  engine-bridge/
    WorkspaceAdapter.ts           the interface every screen uses (from the handoff)
    EngineAdapter.ts              ★ production implementation over src/engine and src/storage (new)
    types.ts                      view models (handoff, plus optional graphs / indexes / relationship / ERROR save result)
    WorkspaceProvider.tsx         React context + useSyncExternalStore
    selectors.ts                  display helpers (+ about:blank as new tab, address-bar URL completion)
  content/examples.ts             example inputs only: starter command script, demo URLs, link suggestions (new)
  components/ui/                  UI kit (unchanged)
  styles/tokens.css               design tokens, scoped to .ntw (unchanged)
  features/<screen>/              overview, browser, branching, replay, recovery, what-if, sessions,
                                  inspector, events, settings, demo, graph, workspace (shell)
```

The handoff's shell sits at `features/workspace/features/workspace/`, as the handoff README suggests. All imports are relative, so the tree is unchanged.

**Routing.** `/` is the landing page, `/app` the workspace, and anything else a minimal not-found page. All three are separate lazy chunks: `/app` never downloads three.js or the landing page, and `/` never downloads the workspace (verified over the network, see below). Inside the workspace, screens are switched by UI state, as in the handoff, not by URL.

**Styles.** Every selector is scoped under `.ntw` (checked mechanically). React Flow's own stylesheet only targets `.react-flow*` elements. The workspace CSS stays loaded after going back to `/`, so this scoping is what keeps the landing page unchanged.

## The engine adapter

`EngineAdapter` implements the handoff's `WorkspaceAdapter` against the real modules.

**Ownership**

- **One adapter per page lifetime.** `WorkspaceRoute` creates it on the first visit to `/app`, outside React state. StrictMode's double mount cannot create a second one, and leaving for `/` and coming back keeps the open sessions.
- **One authoritative engine per open session.** An original session owns a `NavigationEngine`. An alternative owns an `AlternativeSession` and its engine. Commands go only through `engine.dispatch`, and the adapter never edits engine state.
- **No second navigation model.** The UI renders immutable view models derived from engine state. They are rebuilt only when the engine's state or log changes and are cached by state identity, so React renders never replay anything. `getState()` returns the same object until something changes, as `useSyncExternalStore` requires.

**Mapping**

| Engine | View model |
|---|---|
| `BrowserState` tabs, stacks, entries, archive | `SessionSnapshot` (stacks keep the engine's bottom → top order) |
| Ring from `headTabId` following `nextId` | `snapshot.ring` |
| `getNavigationGraph(state, tab)` for every tab | `snapshot.graphs`. The graph layout uses its node statuses, branch membership and edges; positions and styling come from the handoff |
| `engineStateDigest(state)`; hash-map sizes, buckets and longest chain | `snapshot.digest`, `snapshot.indexes` |
| `NavigationEvent` | `EventView` (see below) |
| Counter deltas per applied event | `createdAtSeq` / `archivedAtSeq` |

How `NavigationEvent` maps to `EventView`:

- **Outcome:** `applied` / `noop` / `rejected` become APPLIED / NO_OP / REJECTED.
- **Reason:** the engine's reason code, plus the first violation message if there is one.
- **Structural:** FAIL if the pre-state was invalid or any structural violation was reported, otherwise PASS.
- **Transition:** SKIPPED when the candidate was not evaluated (rejected before execution); FAIL on a transition violation; otherwise PASS. No-ops are transition-validated by the engine, so they show PASS.
- **Digests:** the event's own `stateDigestBefore` and `stateDigestAfter`.
- **Archived and restored branch:** from the archive difference of the event's before and after states.

**Events and replay**

- **Event views** are built incrementally: at dispatch time from the before and after states, and after loading a stored session in one sequential pass over `engineTimeline(engine)`. Each step replays only one event, thanks to the timeline's recent-position cache.
- **Positions, not timestamps.** No timestamps are shown. Positions are event sequence numbers.
- **Consistency indicator:** REJECTED after a rejected command (state intact), CONSISTENT otherwise. The live engine never holds an invalid state, so CORRUPTED is never shown for it.

## Feature mapping

| Screen | Real APIs |
|---|---|
| Browser Simulator, Command Palette, ⌥← / ⌥→ | `dispatch` for all nine commands: VISIT, BACK, FORWARD, OPEN/CLOSE/SWITCH/NEXT/PREVIOUS_TAB, RESTORE_BRANCH. No-ops and rejections are shown as the engine reports them |
| Stack lanes, tab ring, live validation card | Snapshot and `EventView` of the latest event |
| Branching History | `getNavigationGraph` nodes and edges. Restore dispatches `RESTORE_BRANCH`, after `SWITCH_TAB` when the branch belongs to another tab, exactly as designed |
| Time Machine | `engineTimeline(engine).stateAt(p)`: one cached verified timeline per engine, refreshed incrementally when the session grows. Read-only. "Fork from #N" goes to What-if |
| What-if | `forkSession(source, { position, label, id })` (FULL_SESSION verification) and `compareSessions(a, b, { context: open parents })` |
| Recovery Lab | `diagnoseSession`, `resumeRecovered` and `acceptPartialRecovery` on independent JSON copies (see below) |
| Saved Sessions | `SessionStore` (IndexedDB) and `serializeExport` |
| Engine Inspector | Snapshot, events, `validateState(engine.state)` grouped into the designed checks, plus hash-map occupancy |
| Event Log, console, overview | Event views and snapshot |

**What-if comparison**

- **Lineage:** DERIVED only when the engine reports `SHARED_HISTORY`. EQUIVALENT_CONTENT and UNRELATED are INDEPENDENT. The banner also shows the engine's evidence: `VERIFIED_LINEAGE`, `SAME_SOURCE`, `CLAIMED_COMMON_FORK` or `NOT_ESTABLISHED`.
- **Shared path:** the shared prefix is `sharedPathLength` of a tab present in both sides, by scoped identity. "Only in A / B" are the engine's `createdLeft` / `createdRight`.
- **Raw IDs are never matched across sides.** When both sides allocate `entry-7` after the fork, they are shown as two different entries.
- **Verified badge:** reflects the parent's verification status, and forks re-verify the whole parent.

**Recovery Lab scenarios**

Each scenario injects one real fault into a JSON copy of the open session, either its captured replay session or its current state, and runs the engine's diagnosis on it.

| Scenario | Fault (on the copy) | Engine result |
|---|---|---|
| Verify a clean copy | none | HEALTHY |
| Broken tab links | first tab's `nextId` skips a tab (`tab-999` with fewer than 3 tabs) | FULLY_RECOVERED (TAB_LINKS) |
| Missing active tab | `activeTabId = tab-999` | FULLY_RECOVERED (ACTIVE_TAB) |
| Invalid history reference | a back-stack slot set to `entry-9999` | FULLY_RECOVERED (ENTRIES) |
| Damaged branch reference | `archive[0].forkEntryId = entry-9999` (refused if there is no branch) | FULLY_RECOVERED (BRANCHES) |
| Divergent current-state snapshot | the valid state of an earlier position as the "current" snapshot | FULLY_RECOVERED (diverged from history) |
| Modified event | the command of event ⌈0.6 N⌉ replaced | PARTIAL_RECOVERY_AVAILABLE (COMMAND_MODIFIED) |
| Missing event | event ⌊N/2⌋ deleted | PARTIAL_RECOVERY_AVAILABLE (SEQUENCE_MISMATCH) |
| Truncated log | last event removed, footer unchanged | PARTIAL_RECOVERY_AVAILABLE (footer) |
| Damaged initial state | `initialStateDigest` overwritten | UNRECOVERABLE |
| Saved session "…" (one per stored record that failed verification) | none: the record as stored | the record's own diagnosis |

How results are presented:

- **The highlights** in the damaged view are set only for what the diagnosis actually found.
- **Full recovery** rebuilds the state with `resumeRecovered`. The extra check "Rebuilt state equals the live session" compares the digests.
- **Partial recovery** needs the designed acknowledgement checkbox, then `acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition })` on the copy. For a stored record, `saveAcceptedRecovery` saves the continuation as a new record and leaves the damaged original untouched.
- **Nothing is applied automatically,** and a scenario the session cannot support (no branch, no events) reports why instead of inventing a result.
- **The running animation** shows the designed progress list while the diagnosis runs. Diagnosis is synchronous and usually finishes within a frame, so the list is only briefly visible. All results shown come from the engine.

## Guided demo

1. Open `/app`. The workspace opens on `research-session`, a starter session built by dispatching 20 real commands: 3 tabs, archived branches, one rejected invalid URL and one no-op.
2. Click **Run guided demo** (Overview) or **Guided demo** (sidebar).
3. For each of the 11 steps, click **Run step**, look at the screen it opens, then click **Next step**.

| # | Step | Real calls |
|---|---|---|
| 1 | Open several tabs | `newSession('guided-demo')`; OPEN_TAB ×2; SWITCH_TAB tab-1 |
| 2 | Visit pages | VISIT A, B, C |
| 3 | Navigate back | BACK |
| 4 | Visit a different page | VISIT D (must archive C as a branch) |
| 5 | See the archived branch | Branching view of the engine's branch |
| 6 | Restore the branch | RESTORE_BRANCH (D is archived in turn) |
| 7 | Inspect an earlier event | Time Machine at #6 (after VISIT C) |
| 8 | Create a what-if session | `fork(7)`; VISIT E in the alternative; back to the original |
| 9 | Compare the two sessions | `compare` (DERIVED, VERIFIED_LINEAGE, diverges @7) |
| 10 | Corrupt a copy and recover | `runScenario('broken-links')` → FULLY_RECOVERED |
| 11 | Save the session | `saveSession` → IndexedDB rev 1 (then export from Saved Sessions) |

Points to know when presenting:

- **The demo never resets your work.** Step 1 creates a new session, and the previous one stays open (Saved Sessions → Load).
- **The demo is repeatable.** Each run creates another `guided-demo` session.
- **Failures are shown, not hidden.** Every command step checks the engine's outcome. A failure shows the engine's reason inside the demo panel and as a toast, and you can fix the cause and run the step again.

## Persistence

- **Explicit saving.** There is no autosave: Save (button or ⌘S) calls `SessionStore.save` the first time (revision 1) and `update` with the expected revision afterwards.
- **Revision conflicts.** A newer stored revision, for example from another browser tab, returns CONFLICT: nothing is overwritten, and "Save as a copy" writes a new record.
- **Other refusals** are shown with the storage error code, for example a record that no longer continues the session.
- **Listing verifies each record by loading it.** Each record is replayed and verified once per revision, which gives the status column: HEALTHY, RECOVERY_AVAILABLE (partial) or DAMAGED. Damaged records cannot be loaded or forked; their row opens the Recovery Lab on that record.
- **Loading** uses `SessionStore.load`: verified replay, then the resumed engine or alternative. Alternatives keep their lineage, and the parent is recorded when it was saved.
- **Rename and delete.** Rename uses the expected revision. Delete asks for confirmation and refuses the session that is currently open.
- **Export and import**
  - Export writes `navtrace.export` JSON. A clean saved record is exported as stored. An open session with unsaved changes is exported as it is now, verified by replay.
  - Import uses `importRecords(json, { idPolicy: 'GENERATE' })`: everything is verified before an all-or-nothing write, and imported records get new IDs, so re-importing an export never collides.
  - Invalid, duplicate-ID and partially recoverable files are refused with the engine's message, and nothing is added.
- **Storage unavailable.** Without IndexedDB, saving is disabled and the reason is shown. The session can still be used and exported.
- **After a browser refresh,** the page starts with a new unsaved starter session. Saved sessions are listed (verified) under Saved Sessions and load with identical events and digests (verified in Chrome, scenario G).

## Changes made to the approved handoff

No layout, palette, typography or component design was changed.

**Wiring**

- The `PrototypeAdapter`, its simulation and its scenario list were not copied. The new `EngineAdapter` replaces them.
- Example URLs moved to `content/examples.ts`.
- The Saved Sessions "Prototype · preview state" selector was removed, as the handoff instructs.
- Demo steps use the engine's tab IDs (`tab-1`, not `t1`) and check each outcome.

**Graphs**

- **The graph layout uses the engine's graph query:** node statuses, branches and edges. Positions and styling are unchanged.
- **Height fixes.** The Time Machine and What-if graph panels rendered empty, in the approved reference prototype too, because a flex rule made their designed heights (300 / 290 px) indefinite and React Flow measured 0. `flex: none` restores the designed heights. Both graphs now render.
- **React Flow 13** renamed `colorMode` to `forceColorMode`, with the same effect.

**Input and wording**

- **Address bar and command palette** complete scheme-less input like `en.wikipedia.org/wiki/Stack` with `https://`, as a browser does. Other input is passed through unchanged, so invalid URLs are still rejected by the engine (INVALID_URL).
- **New tabs:** `about:blank`, the engine's new-tab URL, shows as the new-tab page.
- **Wording that would otherwise be false:** the broken-ring label shows the real missing tab ID; Time Machine position 0 of an alternative is described as its fork state; the Inspector lookup example uses real IDs and shows hash-map buckets; the stored-record recovery texts.

**Error handling**

- Adapter failures (fork, compare, load, rename, delete, export, recovery, replay) are caught and shown as messages, instead of leaving buttons spinning.
- Save results gained an `ERROR` case for storage refusals other than conflict or unavailability.

**Shell**

- `index.html` also requests Geist weight 600 (the handoff's font URL). The landing page uses only weights 400 and 500, so it is unaffected.
- `/app` sets the page title to "NavTrace — Workspace".

## Browser verification

Real headless Chrome 158 (hardware WebGL, Apple M5) at 1440×900, driven through the DevTools protocol by scripts using only Node built-ins. Results are from the production build (`vite preview`) unless stated.

| Scenario | Checks | Result |
|---|---|---|
| A. Navigation | Back from C lands on B; after VISIT D Forward is disabled and empty; C archived as a branch; APPLIED with PASS/PASS; back stack New tab → A → B | 5/5 |
| B. Branching | Restore makes C current; the restored branch is gone; D archived in turn | 2/2 |
| C. Tabs | 4 tabs with independent histories; NEXT_TAB wraps last → first; PREVIOUS_TAB wraps first → last | 3/3 |
| D. Replay | Scrubbing to #3 shows the earlier state in Replay mode; live statistics and digest unchanged | 3/3 |
| E. What-if | Fork at #20 compared as VERIFIED_LINEAGE; the alternative opens in What-if mode and records its own events; the parent's events and digest unchanged | 4/4 |
| F. Recovery | Broken links: FULLY_RECOVERED and the rebuilt digest equals the live session. Modified event: approval disabled until acknowledged, then applied to the copy. Live session unchanged | 3/3 |
| G. Persistence | Save rev 1; after a page reload the record is listed as verified and loads with identical events and digest; export downloads JSON; re-import verified; invalid import refused with nothing added | 6/6 |
| H. Guided demo | All 11 steps run on the engine; the demo session is saved | 2/2 |
| I. Routing | `/app` renders; back to `/` (landing canvas present, no workspace DOM, landing title back); Launch NavTrace returns with the same open session and no canvas; direct `/app` load | 4/4 |

**Totals:** 32/32 checks, with 0 console warnings or errors on the production build. On the dev server, the run before the What-if graph fix logged React Flow "container needs a width and height" warnings; the fix removed them.

**Lifecycle.** Phase 9A's probe, rerun with the real workspace (production):

| Check | Result |
|---|---|
| Canvases | 1 on `/`, 0 on `/app` |
| Landing animation loop | stops on `/app` (0 calls per frame at rest) |
| `resize` / `pointermove` listeners | back to baseline after leaving `/` |
| Heap after GC over 24 `/` ↔ `/app` round trips | 5.0 → 5.9 → 6.1 MB, levelling off: the first visit creates the kept workspace adapter |
| Console | no warnings |

**Code splitting.** On the network, `/app` loads `index` plus `WorkspaceRoute` (JS and CSS) and no landing chunk; `/` loads `index` plus `LandingRoute` and no workspace chunk.

**Visual comparison.** Each screen was compared with the handoff's `reference-preview.html` served locally. Layout, colours, typography and components match. The differences are the real engine IDs (`entry-5`, `tab-1`, which are longer than the prototype's `e5`, `t1`, so some chips truncate earlier), real data, and the two graphs that now render. The handoff's stretched favicon pills in the page link list are part of the approved prototype and were left as designed.

**Landing page after integration.** The Phase 9A visual comparison was rerun on the production build: all 7 chapters, at desktop and mobile size. Mean colour per chapter matches the approved standalone within 0.05/255 (desktop) and 0.08/255 (mobile), fonts load and the console is clean. The landing module source and CSS chunk are byte-identical to Phase 9A. Only minified identifiers in its JS chunk changed, because the shared entry chunk now also serves the workspace.

**Not tested:** Safari, Firefox, real mobile devices, and narrow layouts below 1440 px. The handoff has no mobile layout.

## Tests

`src/tests/workspace.test.ts` has 16 tests on the real modules, with fake-indexeddb:

- scenarios A–D: dispatch, no-ops and rejections, `getState` identity, replay isolation;
- the starter session;
- scenario E (fork isolation and lineage-aware comparison), plus equivalent content versus shared ancestry;
- scenario F (every recovery scenario, approval, refusals; the live session unchanged);
- persistence: save, reload in a fresh adapter, continue, export, re-import, invalid imports, conflict between two adapters, rename, alternatives with their parent, delete;
- a tampered stored record: diagnosed, and its approved partial recovery saved as a new record;
- the complete 11-step guided demo;
- route isolation (dynamic import only; no three.js, landing or prototype imports).

## Release readiness (Phase 10A)

**Lint warnings.** The 54 Oxlint warnings were reviewed. None affects runtime behaviour, so none was suppressed or "fixed" by restructuring approved code:

- **36 `react(jsx-key)`:** `[label, value]` data tuples passed to `KV`, which renders each value as the single child of a `<dd>` in an index-keyed row. They are not React lists.
- **12 `react(set-state-in-effect)`:** intentional resets and synchronisation. Examples: clearing an error when the demo step changes, clamping the fork slider, resetting the address bar when the current entry changes, stopping playback at the end, and falling back to the active tab when a viewed tab is closed.
- **2 `react-hooks(exhaustive-deps)`:**
  - **Inspector:** the "unnecessary" `snapshot` dependency is what re-runs validation after every state change. Removing it would be a bug.
  - **Browser Simulator:** the dependencies `cur?.id` / `cur?.url` are exactly the values the effect uses.
- **4 `react(only-export-components)`:** these only affect development hot reload.

**Empirical confirmation.** React's development build logged 0 warnings or errors while every screen was exercised at three viewport sizes.

**Viewports.** Every screen was checked at 1280×800, 1366×768 and 1440×900 (156 controls per size):

- page-level horizontal overflow;
- every control can be scrolled into view, sits inside the viewport and is not covered;
- no control is clipped by an `overflow: hidden` ancestor that the user cannot scroll.

One real defect was found and fixed. At 1280 px the Saved Sessions grid's column minimums (1,048 px) exceeded the table width (1,010 px), and the table is `overflow: hidden` above 1180 px. The Delete icon was therefore cut off and unreachable. The name and type column minimums were lowered (200→160, 170→150 px). Column widths at 1366 and 1440 px are unchanged. After the fix, no problems remain at any of the three sizes. The toggle switches report as "covered" by their own track, which is the intended `<label>`-wrapped input.

**Production build.** The 32-check end-to-end suite passed at 1440×900 and at 1280×800, with 0 console problems. It covers all 11 guided-demo steps, explicit save, refresh, verified listing and load from real browser IndexedDB, export, re-import and invalid-import refusal, and direct navigation to `/app`. The exported file is a `navtrace.export` v1 document containing the stored session's 34 events and digest chain.

## Known limitations

- **No autosave.** Saving is explicit (see Persistence).
- **Everything runs on the main thread** (no Web Worker). Dispatch is fast. Loading, importing, listing (which verifies every record once per revision), forking, comparing and recovery replay whole sessions synchronously: fine for demonstration-sized sessions (tens to hundreds of events), noticeable for thousands. See [PERFORMANCE.md](PERFORMANCE.md).
- **After a refresh,** the starter session is recreated with the same name as a saved copy of it, if one was saved. The saved copy is the row with a revision, not marked "never saved".
- **Recovery Lab copies are not kept as sessions.** A recovered copy of the open session is shown, not opened. Stored-record recovery does save a new record.
- **Checksums are non-cryptographic.** Recovery detects accidental corruption and inconsistency, not deliberate tampering that rewrites every digest consistently.
- **Lint warnings.** `npm run lint` reports 54 warnings and 0 errors, all in the handoff's UI code. They were reviewed and classified as having no runtime effect (see Release readiness).
- **Untested environments:** Chrome only (desktop: 1280×800, 1366×768, 1440×900); no dedicated mobile layout.
- **HTTPS required in production:** IDs come from `crypto.randomUUID`, which needs a secure context (HTTPS or localhost).
- **Inspector complexity table:** documented figures (matching [DATA_STRUCTURES.md](DATA_STRUCTURES.md)), not measurements.
