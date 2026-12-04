# NavTrace Landing Page (Phase 9A)

The approved cinematic landing page from the Claude Design handoff (`design_handoff_navtrace_landing`) is integrated into the NavTrace app at `/`. The design is frozen: the module was copied byte for byte, and the only code change is one documented behaviour fix (see [Changes from the handoff](#changes-from-the-handoff)).

> **Update (Phase 9B):** `/app` is now the approved workspace ([WORKSPACE.md](WORKSPACE.md)). `AppPlaceholder` only serves unknown paths (not found). `index.html` also requests Geist weight 600 for the workspace; the landing page uses only 400 and 500 and is unaffected. The landing module source and its CSS chunk are byte-identical to Phase 9A. The landing JS chunk has the same size (443.68 KB) but different minified identifiers, because the shared entry chunk's exports changed now that the workspace also imports React. A Phase 9B rerun of the visual comparison against the standalone on the production build matched within 0.05/255 (desktop) and 0.08/255 (mobile) mean colour per chapter. The "/app" rows below describe the Phase 9A state.

## Architecture

```
index.html              fonts (Google Fonts link), pre-script background, #root
src/main.tsx            StrictMode root, manual scroll restoration
src/App.tsx             route switch + lazy route modules (code splitting)
src/app/
  routes.ts             pure route table: "/" → landing, "/app" → app, else not-found
  router.ts             minimal History-API router: usePathname(), navigate()
  LandingRoute.tsx      lazy chunk: <NavTraceLanding launchHref="/app" onLaunch={…} />
  AppPlaceholder.tsx    lazy chunk: /app placeholder and not-found page
  app-placeholder.css   placeholder styles, scoped to .nt-app-placeholder
src/features/landing/   the approved module (unchanged structure)
  index.ts              public exports
  NavTraceLanding.tsx   markup + mount/unmount lifecycle
  config.ts             approved constants (palette, density, budgets, breakpoints)
  landing.css           all styles, scoped to .nt-root / html.nt-landing-active
  engine/
    LandingController.ts  rAF loop, scroll progress, text reveals, rail, pointer
    ParticleRenderer.ts   three.js renderer, buffers, uniforms, resize, dispose
    math.ts               smoothstep, hex → rgb
    shaders/
      particles.vert.glsl all seven formations and morphing (GPU)
      particles.frag.glsl dot and halo rendering
```

`features/landing/engine/` is the landing page's own animation engine. It is unrelated to the navigation engine in `src/engine`.

The landing module imports only `react`, `three` and its own files. It does not depend on `src/engine`, `src/storage` or any app state. Its only outward connection is the three launch links (`launchHref` / `onLaunch`). A test enforces this independence.

### Animation controller

`LandingController` owns the single `requestAnimationFrame` loop. Each frame it:

- reads `window.scrollY`;
- damps it into chapter progress (0–6, one unit per chapter, 1.8 viewport heights each);
- writes text reveals directly to element styles, so React renders nothing per frame;
- updates the chapter rail and the scroll indicator;
- smooths the pointer;
- passes everything to `ParticleRenderer`.

It skips work while the tab is hidden, and drops to 60% of particles at DPR 1 if frames 31–150 average more than 28 ms. Handoff README §12 has the full choreography (formulas, timings, easing).

### Shaders

One `BufferGeometry` of N particles (90,000 desktop, 36,000 when the shorter side is under 700 px, × 0.7 for the approved Balanced density). Each particle carries two random seed vectors.

- **Vertex shader:** computes every particle's position in formations `uFrom` and `uTo`, then morphs between them with a per-particle stagger, easeInOutCubic and a bent path (hourglass, shatter or swirl). No per-frame CPU buffer work is done.
- **Fragment shader:** draws a soft dot, or a faint gaussian halo for the first 12% of particles at 7× size (a cheap bloom).

The embedded simplex noise is MIT-licensed webgl-noise (see `THIRD_PARTY_NOTICES.md`).

## Routes

| Path | Renders | Loads |
|---|---|---|
| `/` | Approved landing page | Entry chunk + `LandingRoute` chunk (three.js, shaders, landing CSS) |
| `/app` (also `/app/`) | Minimal placeholder ("NavTrace workspace", link back) | Entry chunk + `AppPlaceholder` chunk (0.5 KB); **no three.js** |
| anything else | Minimal not-found page with a link to `/` | Same as `/app` |

**Router.** A History-API router: `pushState` plus `popstate`, read through `useSyncExternalStore`. No routing dependency was added. Browser Back and Forward work.

**Scroll position.** Scroll restoration is manual: every route change scrolls to the top. The landing page is driven by `window.scrollY`, so returning to `/` replays its intro from chapter 1 rather than restoring a mid-scroll position.

**Launch links.** All three ("Launch NavTrace" in the header, "Launch NavTrace" in the hero, "Enter NavTrace" in the final chapter) have `href="/app"`. A plain click navigates client-side; a modified click opens a new tab or window natively.

**Deployment.** Opening `/app` directly needs SPA history fallback (serve `index.html` for unknown paths). `vite dev` and `vite preview` do this already; a static host must be configured for it.

## Dependencies

| Package | Version | Kind | Why |
|---|---|---|---|
| `three` | **0.149.0** (exact pin) | runtime | The approved visuals were rendered with r149. Later releases change colour management (r152+) and drop WebGL1 (r163). Do not upgrade without a visual comparison |
| `@types/three` | **0.149.0** (exact pin) | dev | Types matching the pinned version |

React 19, Vite 8, TypeScript 7 and Oxlint are the project's existing versions. The handoff targeted React 18 and Vite 5; the component uses only `useRef`, `useState` and `useEffect`, and needed no changes. The standalone project's development dependencies were not copied. No GSAP, Lenis, React Three Fiber, router or styling library was added.

### Security audit

| Tree | `npm audit` | `npm audit --omit=dev` |
|---|---|---|
| Integrated NavTrace project | 0 vulnerabilities | 0 vulnerabilities |
| Standalone handoff project | 2: 1 high, 1 moderate | 0 vulnerabilities |

The standalone findings are in **development tooling only** and **do not affect the integrated project**:

- **`vite` 5.4.21 (high).** All its advisories concern the development server: path traversal in optimized deps, `server.fs` bypasses, cross-origin middleware access, and `launch-editor` command and hash issues. The "high" one is a Windows-only `launch-editor` file-existence bypass.
- **`esbuild` 0.21.5 (moderate).** Any website can send requests to a running development server and read the responses.

The integrated project uses Vite 8.4.1, which bundles with Rolldown and has no esbuild dependency. Production dependencies (`three`, `react`, `react-dom`) have no known advisories. No `npm audit fix --force` was run.

## Fonts and licensing

**Fonts.** Geist (400 headlines and body, 500 wordmark; 300 loaded but unused) and Geist Mono (400 labels; 500 loaded but unused). They are loaded from **Google Fonts** by the `<link>` in `index.html`, identical to the approved handoff.

| Item | Detail |
|---|---|
| Licence | SIL Open Font License 1.1 (Vercel, https://github.com/vercel/geist-font). Free to use, embed and self-host; ship `OFL.txt` with the font files if you self-host |
| External requests | The font stylesheet is requested on every route, because the link is in `index.html`. The woff2 font files are only downloaded where the fonts are used (on `/`, not on the placeholder). Visitors' browsers therefore contact Google Fonts |
| Offline / privacy | For offline use or to avoid third-party requests, self-host as described in handoff README §7. That change needs owner approval, because it alters font loading |
| Fallback stack | `'Geist', 'Geist Sans', system-ui, sans-serif` and `'Geist Mono', monospace` (`display=swap`) |

**Third-party notices.** The supplied notices are preserved verbatim in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md): three.js (MIT), React (MIT), Geist fonts (OFL 1.1) and webgl-noise (MIT). The file lists React 18.3.x as in the handoff; the integrated app uses React 19, which is also MIT.

## CSS isolation

**Removed.** The Vite starter styles (`src/index.css`, `src/App.css`) were removed, along with their assets (`src/assets/*`, `public/icons.svg`, `public/favicon.svg`).

- Those styles were global: a centred 1126 px `#root` with borders, global `h1`/`h2`/`p` styles and a light/dark colour scheme. They would have conflicted with the landing layout.
- The approved standalone page had no global CSS besides `landing.css` and the inline base background, so removing them reproduces its styling environment exactly.

**Landing styles** are scoped to `.nt-root`. The only global rules apply while `<html>` has the `nt-landing-active` class (body background, font, colour, hidden scrollbar). The component adds that class on mount and removes it on unmount. A verified run showed `body` falling back to the browser default font on `/app`, so the landing font does not leak.

**Placeholder styles** are scoped to `.nt-app-placeholder` and only loaded with that route.

**Global rules.** The only global rule left is the handoff's inline `html,body{background:#050507;margin:0}` in `index.html`. It prevents a white flash before the scripts load, so it also gives `/app` its dark background.

## Animation lifecycle and cleanup

The handoff component already implements:

| Behaviour | Detail |
|---|---|
| On mount | Adds `nt-landing-active`, creates one `LandingController`, starts one rAF loop, adds one `resize` and one `pointermove` listener on `window` |
| On unmount | Cancels the rAF loop, removes both listeners, disposes both geometries, both materials and the renderer, and removes `nt-landing-active` |
| React StrictMode | The development double mount disposes and recreates the controller. The renderer deliberately does not force a context loss, so the remount reuses the same canvas context |
| WebGL unavailable | `ParticleRenderer.create` returns `null`. A static CSS radial-gradient orb is shown and all text and navigation keep working |
| `prefers-reduced-motion: reduce` | Particle time × 0.15, a near-instant intro, tight scroll damping, text fades only (no blur or travel), a static scroll thumb and instant programmatic scrolling |

The verification below measured all of this in a real browser.

## Browser verification

**Environment.** Headless Google Chrome 158 on the owner's Mac (Apple M5), driven through the Chrome DevTools Protocol by a Node script using only built-ins.

- WebGL ran on the hardware GPU (`ANGLE Metal Renderer: Apple M5`).
- The owner's standalone dev server was compared live with the integrated dev server.
- The standalone server was actually on **port 5174**, not the 5175 stated in the brief; port 5175 was not listening. Port 5173 belongs to an unrelated project and was not used.

### Visual comparison

Each chapter (01–07) was scrolled to the same position the chapter rail uses, left to settle, and screenshotted. This was done at desktop 1440×900 and mobile 390×844 (DPR 2, touch emulation).

| Check | Result |
|---|---|
| Chapter scroll offsets | Identical in both: desktop 0, 1,814, 3,434, 5,054, 6,674, 8,294, 9,720 px; mobile 0, 1,702, …, 9,115 px |
| Text reveals | Every chapter's text fully revealed (opacity ≥ 0.987); no other chapter's text visible |
| Rail | The active rail item matched the chapter |
| Desktop image colour | Mean colour per channel identical to within 0.1 of 255 in all seven chapters |
| Side-by-side review | Same formations (sphere, branching helix, wave, globe with orbit ring, twin orbits, vortex, galaxy), palette, typography, layout, header, rail and buttons at both sizes |
| Fonts | Geist and Geist Mono loaded (`document.fonts.check`) |
| Differences | Only per-particle randomness and animation phase, as expected, plus the Vite DevTools badge below |

**Vite DevTools badge.** A small badge appears in the integrated **dev server** screenshots, reading "⚠ Unauthorized" in the headless profile. It comes from the project's existing `@vitejs/devtools` setting in `vite.config.ts` (`apply: 'serve'`) and is not part of the page. It is absent from the production build: no overlay elements were found in `vite preview`. It is also the source of the slightly higher mean brightness in the mobile dev screenshots.

### Behaviour

| Check | Result |
|---|---|
| Chapter navigation | Rail button 04, header "Time machine", header "What-if", rail 07, "Return to the origin", "Explore the experience" and the wordmark each settled on the right chapter with the matching rail item |
| Reverse scrolling | Smooth-scrolling from chapter 07 back to 02 revealed chapter 02 correctly |
| Launch links | Header "Launch NavTrace", hero "Launch NavTrace" and "Enter NavTrace" all navigate to `/app` |
| Modified clicks | Ctrl-, Cmd- and Shift-clicks are not intercepted (native new tab or window) |
| Back and Forward | `/` → `/app` → Back → `/` (landing re-initializes at the top) → Forward → `/app` |
| Reduced motion (both versions) | Hero visible within 0.7 s; no blur or translate during reveals; static scroll thumb; instant rail scrolling |
| WebGL disabled (both versions) | CSS fallback orb shown; text and rail navigation work; console shows the expected three.js "Error creating WebGL context" and the component's fallback warning (twice in development, because of StrictMode) |

### Lifecycle

Measured by instrumentation injected before page load, counting:

- WebGL contexts created;
- animation-loop callbacks per display frame;
- live `window` `resize`/`pointermove` listeners.

| Measurement | Development server (StrictMode) | Production preview |
|---|---|---|
| Canvases on `/` / on `/app` | 1 / 0 | 1 / 0 |
| Loop callbacks per frame on `/` / on `/app` | 1.0 / 0 | 1.0 / 0 |
| Landing listeners added on `/`, removed on `/app` | +1 resize, +1 pointermove → back to baseline | 1 and 1 → 0 and 0 |
| WebGL contexts per landing mount | 1 (the StrictMode remount reuses it) | 1 |
| Heap after GC, before / after 12 / after 24 more `/`↔`/app` round trips | 6.5 / 6.7 / 6.8 MB | 3.1 / 3.4 / 3.4 MB |
| "Too many active WebGL contexts" after 29 mounts | None | None |
| Console warnings and errors | None | None (apart from `favicon.ico` below) |

The first sample on `/app` showed 0.3 loop callbacks per frame. That sample window began immediately after navigating, so it caught the landing's last scheduled frame. Every later sample on `/app` was 0.

### Code splitting (production preview)

| Visit | Scripts and styles requested |
|---|---|
| `/app` opened directly | `index` (entry), `AppPlaceholder` JS and CSS, Google Fonts CSS. **No landing chunk, no three.js, no font files** |
| `/` | `index`, `LandingRoute` JS and CSS, Google Fonts CSS, and the Geist and Geist Mono woff2 files |

### Not verified

- **Other browsers:** Safari and Firefox were not tested.
- **Real mobile devices:** iOS Safari and Android Chrome were not tested; mobile was checked through Chrome device emulation only.
- **Pointer parallax:** not compared frame by frame, though both versions use the same code.
- **Low-end GPUs:** the adaptive quality step-down was not exercised on slow hardware.
- **Motion over time:** the comparison is of settled frames and measured behaviour. Literal pixel identity is impossible because particle seeds are random per page load.

## Bundle

Production build (`npm run build`, Vite 8, minified):

| Chunk | Size | Gzip | Loaded on |
|---|---:|---:|---|
| `index` (React 19, react-dom, router, shell) | 222.1 KB | 69.7 KB | every route |
| `LandingRoute` (three.js r149, landing module, shaders) | 443.7 KB | 114.5 KB | `/` only |
| `LandingRoute` CSS | 9.1 KB | 2.3 KB | `/` only |
| `AppPlaceholder` JS + CSS | 0.9 KB | 0.6 KB | `/app` and not-found |
| `index.html` | 1.0 KB | 0.6 KB | every route |

Totals:

- **`/`:** 675 KB minified, 186.5 KB gzip, plus the two woff2 font files from Google.
- **`/app`:** 223 KB minified, 70.3 KB gzip.

The standalone build was reported as about 578 KB minified and 159 KB gzip. The difference is mostly React 19's larger `react-dom`, which the project already used, plus the router shell. The three.js chunk is about 444 KB minified because the module imports `three` as a namespace. Nothing was removed to reduce size, and no size warning was suppressed: no chunk exceeds Vite's 500 KB warning limit.

## Changes from the handoff

| Change | File | Visual effect |
|---|---|---|
| Launch links let modified clicks (Cmd, Ctrl, Shift, Alt, non-primary button) follow `launchHref` natively instead of navigating client-side. The handoff README promised this, but the original handler intercepted Cmd- and Ctrl-clicks | `src/features/landing/NavTraceLanding.tsx` (2 lines) | None |
| Page title, `theme-color`, font links and base background copied from the standalone `index.html` | `index.html` | Matches the approved page |
| Vite starter favicon removed | `public/favicon.svg` | The tab shows the browser's default icon; browsers request `/favicon.ico`, which returns 404, exactly as on the approved standalone page |

Everything else in `src/features/landing/` is byte-identical to the handoff. `src/tests/landing.test.tsx` pins the SHA-256 of every module file, so any later change to the frozen design fails the test suite until it is deliberately re-approved.

The approved defaults are unchanged: Ember & Cobalt, Balanced density (70%), motion speed 1×, background `#050507`, the original shaders and the original camera.

## Tests

`src/tests/landing.test.tsx` has 6 tests, which run in Node without a DOM or WebGL:

- route resolution;
- the landing page is only loaded through a dynamic import;
- module file hashes are unchanged;
- the module imports only `react`, `three` and its own files;
- the approved defaults;
- server-rendered markup: one h1, seven chapter sections, seven rail buttons, three launch links to `/app`, and an `aria-hidden` canvas.

Browser behaviour was verified as described above, not by automated tests. Adding automated browser tests would need a new dependency such as Playwright, which was not added.

## Remaining limitations

- **Real browsers and devices:** Safari, Firefox and real mobile devices have not been tested.
- **Fonts:** they come from Google Fonts (a third-party request; no offline support) until self-hosting is approved.
- **Favicon:** there is none, so `/favicon.ico` returns 404. NavTrace needs an owner-supplied favicon.
- **Static hosting:** direct visits to `/app` need SPA fallback configuration.
- **Scroll position:** Back to `/` restarts the landing page at the top and replays the intro, instead of restoring the previous chapter.
- **WebGL contexts:** they are released by garbage collection after unmount, not forced lost. Chrome reclaimed them without warnings over 29 mounts; other browsers are unverified.
- **three.js version:** r149 is old. It has no known advisories today, but any upgrade needs a visual comparison against the approved design.
- **Size of `/`:** the landing route downloads about 187 KB gzip of JavaScript and CSS, and the particle shaders run continuously while the page is visible.
- **Workspace:** the real application workspace (`/app`) is not designed or implemented.
