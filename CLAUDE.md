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

## Strict frontend restriction

Frontend development is prohibited until the project owner explicitly approves it.

Do not modify `App.tsx`, `App.css`, `index.css`, `main.tsx` or other frontend files (`src/components`, `src/hooks`, `index.html`, `public`).

Do not create visual components, layouts, animations, themes, dashboards or design systems.

Do not install additional frontend frameworks or styling libraries.

## Git and security rules

- Work on the current feature branch.
- Do not commit, push, merge or create pull requests without explicit permission.
- Do not expose or commit credentials.
- Do not modify unrelated files.
- Do not disable tests, validation or type checking.

## Phase boundaries

Complete only the explicitly requested phase. Do not automatically proceed to another phase.

After every implementation phase, report files modified, features implemented, test results, build results, architectural decisions and known limitations.
