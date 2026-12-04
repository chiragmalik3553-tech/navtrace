# NavTrace — Intelligent Browser History and Tab Cycle Engine

## Project objective

Build a self-validating browser navigation engine with independent tab histories, circular tab cycling, branching history, deterministic event replay, session recovery, what-if navigation and local persistence.

## Technology stack

- React
- TypeScript
- Vite
- Oxlint
- Vitest
- fast-check
- React Flow (`@xyflow/react`)
- Lucide React
- IndexedDB (`idb`)

## Commands

- `npm run typecheck`: type check (strict mode is the TypeScript 7 default)
- `npm run lint`: Oxlint
- `npm test`: full Vitest suite; `npm run test:property`: property-based tests only
- `npm run build`: type check and production build
- `npm run check`: all of the above

## Development rules

- Keep the core navigation engine (`src/engine`, `src/types`) independent of React and DOM APIs.
- Implement the required data structures ourselves.
- Use strict TypeScript typing.
- Follow test-driven development where practical.
- Use Superpowers selectively for planning, testing and debugging.
- Use Context7 for unfamiliar or version-specific documentation.
- Avoid unnecessary abstractions, dependencies and excessive tool calls.
- Report actual test results and known limitations.
- Preserve deterministic behavior for future event replay. Do not call `Date.now()`, `Math.random()` or similar in engine logic; inject clocks and ID generators.
- Work only within the current repository.

## Frontend scope (Phase 9A landing page, Phase 9B workspace)

The project owner has approved two frontend designs, and both are integrated:

- **Landing page (Phase 9A), design-frozen.** `src/features/landing/` is the approved cinematic landing page, copied from its handoff. No visual, motion, copy, palette, typography or layout changes are allowed; only integration, correctness, compatibility or accessibility fixes, each reported. A content-hash test (`src/tests/landing.test.tsx`) enforces this. It stays independent of `src/engine` and `src/storage`.
- **Application workspace (Phase 9B), authorized.** `src/features/workspace/` is the approved dashboard handoff, connected to the real engine through `engine-bridge/EngineAdapter.ts`. Preserve its approved design (Ember & Cobalt palette, Geist typography, layouts, graph styling, interactions). Integration, correctness and engine-wiring changes are allowed and must be reported; redesigns are not.
- App shell: `index.html`, `src/main.tsx`, `src/App.tsx` and the dependency-free router in `src/app/` (`/` landing, `/app` workspace, anything else a minimal not-found page).

Rules for the workspace:

- Every navigation action goes through the real engine dispatcher; every displayed metric, graph, validation, recovery and comparison result comes from the engine, replay, recovery, what-if or storage APIs. No mock adapters, simulated results or hard-coded success states in production code.
- One authoritative engine per open session. Historical inspection, forks, comparisons and recovery scenarios never mutate the live engine.
- The engine must not be modified for the UI. A genuine engine bug needs a reproduction, a regression test and a separately reported minimal fix.

Still prohibited without separate owner approval: changes to either approved design, new visual themes or design systems, and additional frontend frameworks, animation libraries (GSAP, Lenis, React Three Fiber, …) or styling libraries.

## Git and security rules

- Work on the current feature branch.
- Do not commit, push, merge or create pull requests without explicit permission.
- Do not expose or commit credentials.
- Do not modify unrelated files.
- Do not disable tests, validation or type checking.

## Phase boundaries

Complete only the explicitly requested phase. Do not automatically proceed to another phase.

After every implementation phase, report files modified, features implemented, test results, build results, architectural decisions and known limitations.
