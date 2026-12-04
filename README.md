# NavTrace — Intelligent Browser History and Tab Cycle Engine

NavTrace is a self-validating browser *navigation engine* written in TypeScript. It models what a browser's history and tab system does: per-tab back/forward history, circular tab cycling, branching history and restorable abandoned branches. Every change is validated, audited and replayable.

**Status:**

- The engine (Phases 1–7B) is complete and tested.
- The approved cinematic landing page is integrated at `/` (Phase 9A; see [docs/LANDING.md](docs/LANDING.md)).
- The approved application workspace runs at `/app`, connected to the real engine and to IndexedDB (Phase 9B; see [docs/WORKSPACE.md](docs/WORKSPACE.md)). It covers the browser simulator, branching history, the time machine, the recovery lab, what-if navigation, saved sessions, the engine inspector, the event log and an 11-step guided demo.

NavTrace does not load or render web pages: it models navigation history only. The workspace's browser viewport is a modeled page, not an embedded website.

## What the engine does

- **Independent tab histories.** Each tab has its own back and forward stacks.
- **Tab cycling.** Tabs form a circular doubly linked list, with next and previous wrap-around.
- **Branching history.** Forward history discarded by a new visit is archived, and `RESTORE_BRANCH` makes it the active path again.
- **Transactional commands.** Every command runs on a candidate state that is validated, both structurally and against the command's transition rules, before it is committed. An invalid result is rolled back.
- **Audit log.** Every attempt, including rejections and no-ops, is logged with chained checksums.
- **Deterministic replay.** Any earlier state can be inspected, and recorded sessions are verified event by event.
- **Self-healing recovery.** Damaged sessions and snapshots are diagnosed and recovered, with explicit approval before any history is given up.
- **What-if sessions.** A session can be forked at any verified position, with lineage and lineage-aware comparison.
- **Local persistence.** Sessions are stored in IndexedDB with revision conflict detection, verified loading and JSON import and export.

The data structures (hash map, stacks, circular tab list) are implemented in the project, not taken from libraries. The engine (`src/engine`, `src/types`, `src/utils`) does not depend on React or the DOM.

## Quick example

```ts
import { NavigationEngine } from './src/engine/engine'
import { getActivePath } from './src/engine/queries'

const engine = new NavigationEngine()
engine.dispatch({ type: 'VISIT', url: 'https://example.com/' })
engine.dispatch({ type: 'OPEN_TAB', url: 'https://news.example/' })
engine.dispatch({ type: 'PREVIOUS_TAB' })
console.log(getActivePath(engine.state)?.entries.map((e) => e.url))
```

## Running the app

```bash
npm install
npm run dev        # http://localhost:5173
```

| Route | What it shows |
|---|---|
| `/` | The approved landing page: a scroll-driven three.js particle experience in seven chapters |
| `/app` | The NavTrace workspace: every action is a real engine command |

To get started:

1. Open http://localhost:5173/ and click **Launch NavTrace**, or go to http://localhost:5173/app directly.
2. The workspace opens on `research-session`, a starter session created by real engine commands.
3. Click **Run guided demo** and step through the 11 steps (each runs real commands; see [docs/WORKSPACE.md](docs/WORKSPACE.md#guided-demo)).
4. Or explore freely:
   - **Browser Simulator:** type a URL, Back and Forward, open, close and cycle tabs.
   - **Branching History:** restore an archived branch.
   - **Time Machine:** scrub through history (read-only).
   - **What-if:** fork and compare.
   - **Recovery Lab:** corrupt a copy and recover it.
   - **Saved Sessions:** save (⌘S), load, rename, delete, export and import JSON.

Sessions are saved explicitly to IndexedDB in this browser and survive a refresh; there is no autosave. Each route is code-split: `/app` never downloads three.js and `/` never downloads the workspace. The pages load the Geist fonts from Google Fonts. A static host needs SPA fallback so that `/app` loads when opened directly; for a production check, run `npm run build && npm run preview`.

## Commands

| Command | Purpose |
|---|---|
| `npm run typecheck` | TypeScript type check (strict) |
| `npm run lint` | Oxlint |
| `npm test` | Full Vitest suite |
| `npm run test:property` | Property-based (fast-check) tests only |
| `npm run build` | Type check and production build |
| `npm run check` | All of the above |
| `npm run bench` | Engine benchmark suite (Node; see [docs/PERFORMANCE.md](docs/PERFORMANCE.md)) |

## Documentation

| Document | Contents |
|---|---|
| [docs/ENGINE_API.md](docs/ENGINE_API.md) | Practical API reference for frontend integration |
| [docs/WORKSPACE.md](docs/WORKSPACE.md) | Workspace integration: engine adapter, feature mapping, guided demo, persistence, browser verification, limitations |
| [docs/LANDING.md](docs/LANDING.md) | Landing page integration: architecture, routes, lifecycle, browser verification, bundle |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Licences: three.js, React, React Flow, Lucide, Geist fonts, webgl-noise |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, transaction pipeline, validation layers, testing strategy |
| [docs/DATA_STRUCTURES.md](docs/DATA_STRUCTURES.md) | Hash map, stacks, tab ring, branch archive and their complexity |
| [docs/FEATURES.md](docs/FEATURES.md) | Command semantics, branch restoration, query API |
| [docs/REPLAY.md](docs/REPLAY.md) | Session format, verified replay, timeline and checkpoints |
| [docs/RECOVERY.md](docs/RECOVERY.md) | Diagnosis, complete and partial recovery |
| [docs/WHAT_IF.md](docs/WHAT_IF.md) | Forking, lineage, comparison |
| [docs/PERSISTENCE.md](docs/PERSISTENCE.md) | IndexedDB storage, conflicts, import/export, privacy |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | Benchmark methodology, before/after results, complexity |
| [docs/AUDIT.md](docs/AUDIT.md) | Audit findings and fixes |

## Technology

React 19, TypeScript 7 (strict), Vite 8, Oxlint, Vitest with fast-check, `idb` for IndexedDB, and `fake-indexeddb` for tests. The landing page uses three.js 0.149.0 (pinned to the approved rendering) with custom GLSL shaders. The workspace uses React Flow (`@xyflow/react`) for graphs and Lucide React for icons.

## Limitations

- No web-page rendering: the workspace models navigation; pages are not loaded.
- The landing page and workspace have been verified in Chrome only (the workspace at 1440×900), not in Safari, Firefox or on real mobile devices. The workspace has no dedicated mobile layout.
- Workspace persistence is explicit (no autosave), and all engine work runs on the main thread: loading, importing, forking and recovery replay whole sessions synchronously, which suits demonstration-sized sessions. See [docs/WORKSPACE.md](docs/WORKSPACE.md#known-limitations).
- Storage is tested with `fake-indexeddb` under Node and was exercised in real Chrome through the workspace (save, refresh, load, export, import).
- Checksums are non-cryptographic: they detect accidental corruption, not deliberate tampering.
- Per-command cost grows with state size. Very long sessions (many thousands of commands) take seconds to replay or load. See [docs/PERFORMANCE.md](docs/PERFORMANCE.md).
