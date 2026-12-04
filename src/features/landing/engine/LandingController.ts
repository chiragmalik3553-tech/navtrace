import { ParticleRenderer } from './ParticleRenderer';
import { smoothstep as sm } from './math';
import {
  BREAKPOINT_NARROW,
  LAST_FORMATION,
  SECTION_SCROLL_VH as SH,
  SHORT_VIEWPORT,
  type LandingOptions,
} from '../config';

interface RevealEl { el: HTMLElement; ch: number; j: number; o: number; y: number }
interface RailItem { el: HTMLElement; line: HTMLElement; name: HTMLElement; num: HTMLElement }

/**
 * Framework-agnostic driver for the landing page. One requestAnimationFrame loop:
 *   window.scrollY → raw progress (0..6) → damped `cur` → particle uniforms + DOM text reveals.
 * Writes styles directly to DOM nodes (never via React state) so scrolling causes zero React renders.
 *
 * DOM contract (set in NavTraceLanding.tsx):
 *   [data-ch][data-rv]  reveal element: chapter index + stagger index
 *   [data-rail]         chapter rail button, containing [data-rline] [data-rname] [data-rnum]
 *   [data-navlinks]     header link group  ·  [data-railwrap] rail container
 *   [data-scrollind]    hero scroll indicator  ·  [data-scrollbar] its moving thumb
 */
export class LandingController {
  private cur = 0;
  private intro = 0;
  private time = 0;
  private mx = 0;
  private my = 0;
  private tmx = 0;
  private tmy = 0;
  private frames = 0;
  private ftSum = 0;
  private last = 0;
  private raf = 0;
  private activeRail = -1;
  private reduced = false;
  private els: RevealEl[] = [];
  private rail: RailItem[] = [];
  private navLinks: HTMLElement | null = null;
  private railWrap: HTMLElement | null = null;
  private scrollInd: HTMLElement | null = null;
  private scrollBar: HTMLElement | null = null;
  private gl: ParticleRenderer | null = null;
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private opts: LandingOptions;
  private onFallback: () => void;

  constructor(root: HTMLElement, canvas: HTMLCanvasElement, opts: LandingOptions, onFallback: () => void) {
    this.root = root;
    this.canvas = canvas;
    this.opts = opts;
    this.onFallback = onFallback;
  }

  start(): void {
    this.reduced = !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.cacheEls();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onMove, { passive: true });
    this.gl = ParticleRenderer.create(this.canvas);
    if (!this.gl) this.onFallback();
    this.resize();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  setOptions(opts: LandingOptions): void {
    this.opts = opts;
  }

  /** Smooth-scroll to a chapter (0..6). */
  goTo(i: number): void {
    const vh = window.innerHeight;
    const top = i >= LAST_FORMATION ? document.documentElement.scrollHeight : i === 0 ? 0 : (i + 0.12) * SH * vh;
    window.scrollTo({ top, behavior: this.reduced ? 'auto' : 'smooth' });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onMove);
    this.gl?.dispose();
    this.gl = null;
  }

  private cacheEls(): void {
    const root = this.root;
    this.els = Array.from(root.querySelectorAll<HTMLElement>('[data-rv]')).map((el) => ({
      el,
      ch: Number(el.dataset.ch),
      j: Number(el.dataset.rv),
      o: -1,
      y: 0,
    }));
    this.rail = Array.from(root.querySelectorAll<HTMLElement>('[data-rail]')).map((el) => ({
      el,
      line: el.querySelector<HTMLElement>('[data-rline]')!,
      name: el.querySelector<HTMLElement>('[data-rname]')!,
      num: el.querySelector<HTMLElement>('[data-rnum]')!,
    }));
    this.navLinks = root.querySelector('[data-navlinks]');
    this.railWrap = root.querySelector('[data-railwrap]');
    this.scrollInd = root.querySelector('[data-scrollind]');
    this.scrollBar = root.querySelector('[data-scrollbar]');
    this.activeRail = -1;
  }

  private onResize = (): void => this.resize();

  private onMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    this.tmx = (e.clientX / window.innerWidth) * 2 - 1;
    this.tmy = (e.clientY / window.innerHeight) * 2 - 1;
  };

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const narrow = w < BREAKPOINT_NARROW;
    if (this.navLinks) this.navLinks.style.display = narrow ? 'none' : 'flex';
    if (this.railWrap) this.railWrap.style.display = narrow ? 'none' : 'flex';
    if (this.scrollInd) this.scrollInd.style.display = h < SHORT_VIEWPORT ? 'none' : 'flex';
    this.gl?.resize(w, h, narrow);
  }

  private tick = (now: number): void => {
    this.raf = requestAnimationFrame(this.tick);
    if (document.hidden) {
      this.last = now;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    const R = this.reduced;
    const speed = this.opts.motionSpeed * (R ? 0.15 : 1);
    this.time += dt * speed;
    const vh = window.innerHeight;
    const raw = Math.min(LAST_FORMATION, Math.max(0, window.scrollY / (SH * vh)));
    // Critically-damped follow: fast flicks can never leave the scene in an in-between state.
    this.cur += (raw - this.cur) * (1 - Math.exp(-dt * (R ? 30 : 4.2)));
    if (Math.abs(raw - this.cur) < 0.0005) this.cur = raw;
    this.intro = Math.min(1, this.intro + dt / (R ? 0.05 : 2.6));
    this.updateText(now);
    if (this.gl) this.renderGL(dt);
  };

  private updateText(now: number): void {
    const cur = this.cur;
    const intro = this.intro;
    const R = this.reduced;
    for (const it of this.els) {
      const local = cur - it.ch;
      const j = it.j;
      let a: number;
      if (it.ch === 0) a = sm(0.3 + j * 0.07, 0.75 + j * 0.07, intro);
      else if (it.ch === LAST_FORMATION) a = sm(-0.22 + j * 0.018, -0.1 + j * 0.018, local);
      else a = sm(-0.14 + j * 0.025, 0.02 + j * 0.025, local);
      const z = it.ch === LAST_FORMATION ? 1 : 1 - sm(0.28 + j * 0.015, 0.44 + j * 0.015, local);
      const o = a * z;
      const y = R ? 0 : (1 - a) * 26 - (1 - z) * 22;
      const b = R ? 0 : (1 - a) * 12 + (1 - z) * 8;
      if (Math.abs(o - it.o) < 0.002 && Math.abs(y - it.y) < 0.05) continue;
      it.o = o;
      it.y = y;
      const s = it.el.style;
      s.opacity = o.toFixed(3);
      s.transform = `translate3d(0,${y.toFixed(2)}px,0)`;
      s.filter = b > 0.05 ? `blur(${b.toFixed(2)}px)` : 'none';
      s.visibility = o < 0.01 ? 'hidden' : 'visible';
    }
    const act = Math.min(LAST_FORMATION, Math.max(0, Math.round(cur)));
    if (act !== this.activeRail) {
      this.activeRail = act;
      this.rail.forEach((r, i) => {
        const on = i === act;
        r.line.style.width = on ? '28px' : '14px';
        r.line.style.background = on ? '#FF6537' : '#5E5E68';
        r.name.style.opacity = on ? '1' : '0';
        r.num.style.color = on ? '#F5F5F7' : '#5E5E68';
        r.name.style.color = on ? '#F5F5F7' : '#5E5E68';
        if (on) r.el.setAttribute('aria-current', 'step');
        else r.el.removeAttribute('aria-current');
      });
    }
    if (this.scrollBar) {
      const k = R ? 0.3 : (now / 1800) % 1;
      this.scrollBar.style.transform = `translate3d(0,${(-14 + k * 54).toFixed(1)}px,0)`;
    }
  }

  private renderGL(dt: number): void {
    const gl = this.gl!;
    gl.sync(this.opts);
    // Adaptive quality: average frame time over frames 31–150; step down if slower than ~36fps.
    if (this.frames < 150) {
      this.frames++;
      if (this.frames > 30) this.ftSum += dt;
      if (this.frames === 150 && this.ftSum / 120 > 0.028) {
        gl.degrade(window.innerWidth, window.innerHeight, window.innerWidth < BREAKPOINT_NARROW);
      }
    }
    const k = 1 - Math.exp(-dt * 2.5);
    this.mx += (this.tmx - this.mx) * k;
    this.my += (this.tmy - this.my) * k;
    gl.render(this.cur, this.time, this.intro, this.mx, this.my);
  }
}
