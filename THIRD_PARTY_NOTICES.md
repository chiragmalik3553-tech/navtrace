# Third-party notices — NavTrace landing page

| Component | Version | Licence | Source |
|---|---|---|---|
| three.js | 0.149.0 | MIT | https://github.com/mrdoob/three.js |
| React / React DOM | 18.3.x | MIT | https://github.com/facebook/react |
| Geist, Geist Mono (fonts) | current | SIL Open Font License 1.1 | https://github.com/vercel/geist-font |
| webgl-noise (3D simplex noise, embedded in `particles.vert.glsl`) | — | MIT | https://github.com/ashima/webgl-noise — © Ian McEwan, Ashima Arts; Stefan Gustavson |

Build-time only (not shipped): Vite (MIT), @vitejs/plugin-react (MIT), TypeScript (Apache-2.0), Oxlint (MIT).

## Notes

- **MIT components:** keep their copyright notices in the source distributions. Bundled builds normally satisfy this through the bundler's licence comments.
- **Geist fonts (OFL 1.1):**
  - Served from Google Fonts: no action is needed.
  - Self-hosted: ship `OFL.txt` alongside the font files.
  - Do not sell the fonts on their own.
- **Visual inspiration:** the GetLayers "New Era" reference video was used for inspiration only. No code, assets or branding from it are included.

---

# Third-party notices — NavTrace workspace (dashboard)

From the approved dashboard handoff (`design_handoff_navtrace_dashboard/THIRD_PARTY_NOTICES.md`), with the versions actually installed in this repository (Phase 9B added no dependency; all were already in `package.json`):

| Component | Installed | Licence | Source |
|---|---|---|---|
| React / React DOM | 19.3.1 | MIT | https://github.com/facebook/react |
| @xyflow/react (React Flow) | 13.0.3 (handoff targeted ^12) | MIT | https://github.com/xyflow/xyflow |
| @xyflow/system, zustand, react-compiler-runtime (React Flow runtime dependencies) | 1.0.1, 5.1.0, 1.0.0 | MIT | via @xyflow/react |
| lucide-react | 1.87.0 (handoff targeted ^0.460) | ISC | https://github.com/lucide-icons/lucide |
| Geist, Geist Mono (fonts) | current | SIL Open Font License 1.1 | https://github.com/vercel/geist-font |

Build-time only: Vite (MIT), @vitejs/plugin-react (MIT), TypeScript (Apache-2.0), Oxlint (MIT).

## Notes

- **React Flow attribution:** the attribution link in the corner of each graph is kept, styled subtly. React Flow asks commercial users to keep it unless they have a React Flow Pro subscription.
- **Geist fonts (OFL 1.1):** loaded from Google Fonts (weights 300–600 and Geist Mono 400–500); self-hosting would require shipping `OFL.txt`.
- **Not shipped:** the handoff's `reference-preview.html`, `support.js` and `preview/dev-loader.js` (preview runtime loading @babel/standalone and esm.sh modules) and its `src/prototype/` (PrototypeAdapter, simulation, fixtures) were not copied into the repository.
