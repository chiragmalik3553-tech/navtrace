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

## Frontend restriction (narrow Phase 9A authorization)

The project owner has approved exactly one frontend scope: integrating the approved cinematic landing page (the Claude Design handoff) and the minimum routing it needs.

Authorized:

- `src/features/landing/`: the approved landing-page module, copied from the handoff with no visual, motion, copy or layout changes. Only integration, correctness, compatibility or accessibility fixes are allowed, and every one must be reported.
- The app shell needed to host it: `index.html`, `src/main.tsx`, `src/App.tsx`, the minimal router in `src/app/`, and removal or isolation of the Vite starter styles and assets.
- `/` for the landing page and `/app` for a deliberately minimal temporary placeholder.

Still prohibited until the project owner separately approves their designs:

- The real application workspace, dashboard, browser simulator, and the interfaces for branching history, time machine, recovery and what-if navigation.
- Any change to the approved landing-page design, palette, typography, copy or animation.
- New visual components, layouts, animations, themes or design systems beyond the above.
- Additional frontend frameworks, animation libraries (GSAP, Lenis, React Three Fiber, …) or styling libraries.

The landing page must stay independent of `src/engine` and `src/storage`, and the engine must not be modified for it.

## Git and security rules

- Work on the current feature branch.
- Do not commit, push, merge or create pull requests without explicit permission.
- Do not expose or commit credentials.
- Do not modify unrelated files.
- Do not disable tests, validation or type checking.

## Phase boundaries

Complete only the explicitly requested phase. Do not automatically proceed to another phase.

After every implementation phase, report files modified, features implemented, test results, build results, architectural decisions and known limitations.
