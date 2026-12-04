/**
 * Phase 9A smoke tests for the approved landing page and the minimal router.
 * They run in Node without a DOM or WebGL (no new test dependencies): the
 * landing markup is checked through server rendering, which runs no effects,
 * so no WebGL context or animation loop is created.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { APP_PATH, LANDING_PATH, resolveRoute } from '../app/routes'
import { DEFAULT_OPTIONS, DENSITY, PALETTES, PARTICLES, SECTION_SCROLL_VH } from '../features/landing/config'
import { NavTraceLanding } from '../features/landing'

const moduleSources = import.meta.glob('../features/landing/**/*.{ts,tsx,glsl}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
// Vitest blanks CSS imports (even with ?raw), so the stylesheet is read from disk with Node's built-in fs.
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL, encoding: 'utf8'): string } } }).process.getBuiltinModule('node:fs')
moduleSources['../features/landing/landing.css'] = nodeFs.readFileSync(new URL('../features/landing/landing.css', import.meta.url), 'utf8')
const shellSources = import.meta.glob(['../App.tsx', '../main.tsx', '../app/*.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

/**
 * SHA-256 of every file of the approved module. The module was copied
 * byte-for-byte from the design handoff; NavTraceLanding.tsx differs only by
 * the documented modified-click fix (docs/LANDING.md). Any other change to
 * the frozen design must be deliberate and re-approved.
 */
const APPROVED_HASHES: Record<string, string> = {
  'NavTraceLanding.tsx': 'a7d1b4c8be60467ce8de45fafc0dbd223638b1cba4c2eee8aa002458d8d55183',
  'config.ts': '061101a0e754fcfbcecd24724d568a2b82cc1aa9768bfb55ecf4987997c06dca',
  'engine/LandingController.ts': '2a39c13fe852a4f21bda9553fef2f579ea9d0275794a35339ac343804f401365',
  'engine/ParticleRenderer.ts': 'f581ceec7a95eea4383690511118281c2dc962b482ac40d84580028c8aec7a6e',
  'engine/math.ts': '3ad8d007decc2ea0c2c8e70c5e47d1874338d4f29c89e3641cebe1b1d29338bb',
  'engine/shaders/particles.frag.glsl': '0186e524a179c4cae0ea35aca3ddc98b449ebee243ea46d8d73d2012c435e51f',
  'engine/shaders/particles.vert.glsl': '39824357261a45c1093d6a406ac86c411cb6e0032695c0dd54f15e79e86014ed',
  'index.ts': '396c904586d7ee9568428ec37d60bb2c08826abbc5c608709cb3a620b5529662',
  'landing.css': '2e1fbf24dccaf12821359f3e7b7ff2fa58c25313f682eb8f269cbd00f6eff5fa',
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const relative = (path: string) => path.replace('../features/landing/', '')

describe('routes', () => {
  it('maps / to the landing page, /app to the placeholder and anything else to not-found', () => {
    expect(resolveRoute(LANDING_PATH)).toBe('landing')
    expect(resolveRoute(APP_PATH)).toBe('app')
    expect(resolveRoute('/app/')).toBe('app')
    expect(resolveRoute('/app/extra')).toBe('not-found')
    expect(resolveRoute('/workspace')).toBe('not-found')
  })

  it('loads the landing page only through a dynamic import (route-level code splitting)', () => {
    const shell = Object.entries(shellSources).filter(([path]) => !path.endsWith('LandingRoute.tsx'))
    for (const [path, source] of shell) {
      expect(source, path).not.toMatch(/from ['"][^'"]*features\/landing/)
      expect(source, path).not.toMatch(/from ['"]three['"]/)
      expect(source, path).not.toMatch(/from ['"]\.\/app\/LandingRoute['"]/)
    }
    expect(shellSources['../App.tsx']).toMatch(/lazy\(\(\) => import\('\.\/app\/LandingRoute'\)\)/)
  })
})

describe('approved landing module', () => {
  it('is unchanged from the approved handoff (content hashes)', async () => {
    const actual: Record<string, string> = {}
    for (const [path, source] of Object.entries(moduleSources)) actual[relative(path)] = await sha256(source)
    expect(actual).toEqual(APPROVED_HASHES)
  })

  it('imports nothing but react, three and its own files (independent of the navigation engine)', () => {
    for (const [path, source] of Object.entries(moduleSources)) {
      if (!/\.tsx?$/.test(path)) continue
      for (const [, specifier] of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
        if (!specifier!.startsWith('.')) {
          expect(['react', 'three'], `${path} imports ${specifier}`).toContain(specifier)
          continue
        }
        const resolved = new URL(specifier!, `file:///root/${relative(path)}`).pathname
        expect(resolved.startsWith('/root/'), `${path} imports ${specifier} outside the module`).toBe(true)
      }
    }
  })

  it('keeps the approved defaults', () => {
    expect(DEFAULT_OPTIONS).toEqual({ palette: 'Ember & Cobalt', density: 'Balanced', motionSpeed: 1 })
    expect(DENSITY.Balanced).toBe(0.7)
    expect(PALETTES['Ember & Cobalt']).toEqual(['#426BFF', '#7296FF', '#FF6537', '#FF493B', '#8960D8'])
    expect(PARTICLES.desktop).toBe(90000)
    expect(PARTICLES.mobile).toBe(36000)
    expect(SECTION_SCROLL_VH).toBe(1.8)
  })

  it('renders the seven chapters, the chapter rail and three launch links to /app', () => {
    const html = renderToStaticMarkup(<NavTraceLanding launchHref={APP_PATH} onLaunch={() => undefined} />)
    expect(html.match(/<h1/g)).toHaveLength(1)
    expect(html).toContain('History is no longer<br/>a straight line.')
    for (const id of ['origin', 'branches', 'time', 'recovery', 'whatif', 'local', 'universe']) expect(html).toContain(`<section id="${id}"`)
    expect(html.match(/data-rail="/g)).toHaveLength(7)
    const launches = [...html.matchAll(/<a href="([^"]*)"[^>]*>(?:<span>)?(Launch NavTrace|Enter NavTrace)/g)]
    expect(launches.map((m) => [m[1], m[2]])).toEqual([
      ['/app', 'Launch NavTrace'],
      ['/app', 'Launch NavTrace'],
      ['/app', 'Enter NavTrace'],
    ])
    expect(html).toContain('<canvas aria-hidden="true" class="nt-canvas"></canvas>')
  })
})
