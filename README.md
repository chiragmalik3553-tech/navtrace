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

The engine (`src/engine`, `src/types`, `src/utils`) does not depend on React or the DOM.

## The four headline features

| Feature | In the workspace (`/app`) | Engine API behind it |
|---|---|---|
| **Branching History** | Go Back and visit somewhere new: the abandoned forward path is kept as an archived branch, drawn as a Git-style tree. **Restore branch** makes it the active path again, and the path it replaces is archived in turn, so nothing is lost | `VISIT`, `RESTORE_BRANCH`, `getNavigationGraph` |
| **Browser Time Machine** | Scrub, step or play through every recorded event and inspect the tabs, stacks, event and graph at that position. Read-only: the live session never changes. **Fork from #N** starts a what-if | `ReplayTimeline` (verified replay with checkpoints) |
| **Recovery Lab** | Inject a real fault (broken tab links, missing active tab, invalid history, modified, missing or truncated events, …) into an isolated copy. The engine diagnoses it as HEALTHY, FULLY_RECOVERED, PARTIAL_RECOVERY_AVAILABLE or UNRECOVERABLE and rebuilds the verified state. Partial recovery requires explicit approval | `diagnoseSession`, `resumeRecovered`, `acceptPartialRecovery` |
| **What-if Navigation** | Fork an independent alternative session at any verified position, browse differently and compare: shared ancestry versus merely equivalent content, divergence point, entries and branches only on each side. The original is never modified | `forkSession`, `compareSessions` |

Supporting all four: independent per-tab histories, circular tab cycling, validation of every command, an immutable event log with chained checksums, and local persistence (IndexedDB) with verified JSON export and import.

## Data structures

Implemented in the project, not taken from libraries (details and complexity in [docs/DATA_STRUCTURES.md](docs/DATA_STRUCTURES.md)):

| Structure | Used for | Key operations |
|---|---|---|
| Hash map: separate chaining, FNV-1a, doubles above load factor 0.75, copy-on-write buckets | Tabs and entries by ID | get / set / delete O(1) average |
| Two stacks per tab (arrays, top at the end) | Back and Forward history | push / pop O(1) amortized |
| Circular doubly linked list (`prevId` / `nextId` through the tab map) | Tab order, NEXT_TAB / PREVIOUS_TAB with wrap-around | next / previous O(1) |
| Branch archive (ordered list of parent-linked entry chains) | Abandoned forward paths, restorable | archive O(F), restore O(D + L + A + B) |
| Parent links between entries (a tree per tab) | Navigation graph and ancestry | ancestry O(depth) |
| Append-only event log with chained checksums | Audit, replay, recovery | append O(1 + command size) |

A complete validated command costs O(S log S) for state size S, because the whole state is validated and digested before it is committed.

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

## Installation and running

Requirements: Node.js 22.12 or later (22.12+, 24 or 26; Vite 8 itself accepts 20.19+, but the test runner needs 22.12+) and npm. No backend, account or environment variables are needed.

```bash
npm install
npm run dev                      # development server, http://localhost:5173 (or the next free port)
npm run build && npm run preview # production build, served locally with SPA fallback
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

## Deploying as a static site

`npm ci && npm run build` produces a static site in `dist/` (no server code, no environment variables). Requirements for the host:

- **SPA fallback:** every path that is not a file must return `dist/index.html` with status 200, so that `/app` works when opened directly or refreshed. Examples:
  - Netlify: `/* /index.html 200` in `_redirects`.
  - Vercel: already configured by `vercel.json` in the repository root (`/(.*)` → `/index.html`; real files such as `/assets/*` are served first).
  - nginx: `try_files $uri $uri/ /index.html;`.
  - Cloudflare Pages: serves SPA fallback by default when no `404.html` exists.
  - GitHub Pages has no rewrites. Copying `index.html` to `404.html` works, but `/app` is then served with status 404.
- **Domain root:** serve at the root of a domain (Vite `base` is `/`, and the router uses absolute `/` and `/app` paths). A sub-path deployment needs `base` and router changes.
- **HTTPS:** session storage and forking use `crypto.randomUUID`, which browsers provide only in secure contexts (HTTPS or localhost).
- **Caching:** files under `dist/assets/` are content-hashed and can be cached as immutable. `index.html` should not be cached long-term.
- **External requests:** the page loads Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`). A Content-Security-Policy, if you add one, must allow these and inline style attributes.
- **Data location:** saved sessions are stored per browser and per origin. Moving to another domain starts with an empty session list (export and import JSON to move them).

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
- The landing page and workspace have been verified in Chrome only (the workspace at 1280×800, 1366×768 and 1440×900), not in Safari, Firefox or on real mobile devices. The workspace is designed for laptop and desktop screens and has no dedicated mobile layout.
- Workspace persistence is explicit (no autosave), and all engine work runs on the main thread: loading, importing, forking and recovery replay whole sessions synchronously, which suits demonstration-sized sessions. After a browser refresh the workspace starts with a fresh starter session; saved sessions are under **Saved Sessions**. See [docs/WORKSPACE.md](docs/WORKSPACE.md#known-limitations).
- Saved sessions live in this browser's IndexedDB (not encrypted; the browser may clear it). Export JSON to keep a copy. There is no server-side storage or sharing.
- The pages load the Geist fonts from Google Fonts, and there is no favicon yet.
- Storage is tested with `fake-indexeddb` under Node and was exercised in real Chrome through the workspace (save, refresh, load, export, import).
- Checksums are non-cryptographic: they detect accidental corruption, not deliberate tampering.
- Per-command cost grows with state size. Very long sessions (many thousands of commands) take seconds to replay or load. See [docs/PERFORMANCE.md](docs/PERFORMANCE.md).
