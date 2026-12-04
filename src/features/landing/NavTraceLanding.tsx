import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { LandingController } from './engine/LandingController';
import { DEFAULT_OPTIONS, type Density, type PaletteName } from './config';
import './landing.css';

export interface NavTraceLandingProps {
  /** Particle colour palette. Approved: 'Ember & Cobalt'. */
  palette?: PaletteName;
  /** Particle budget multiplier. Approved: 'Balanced'. */
  density?: Density;
  /** Global time multiplier for particle motion (0.25–2). Approved: 1. */
  motionSpeed?: number;
  /** href for the three "Launch / Enter NavTrace" buttons. */
  launchHref?: string;
  /** If provided, called instead of following launchHref (e.g. router navigate). */
  onLaunch?: () => void;
}

const RAIL = [
  { name: 'Origin', aria: 'Origin' },
  { name: 'Branches', aria: 'Branching history' },
  { name: 'Time', aria: 'Time machine' },
  { name: 'Recovery', aria: 'Recovery' },
  { name: 'What-if', aria: 'What-if navigation' },
  { name: 'Local', aria: 'Local by design' },
  { name: 'Universe', aria: 'The navigation universe' },
];

export function NavTraceLanding({
  palette = DEFAULT_OPTIONS.palette,
  density = DEFAULT_OPTIONS.density,
  motionSpeed = DEFAULT_OPTIONS.motionSpeed,
  launchHref = '#launch',
  onLaunch,
}: NavTraceLandingProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctrl = useRef<LandingController | null>(null);
  const initialOpts = useRef({ palette, density, motionSpeed });
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;
    document.documentElement.classList.add('nt-landing-active');
    const c = new LandingController(root, canvas, initialOpts.current, () => setFallback(true));
    ctrl.current = c;
    c.start();
    return () => {
      c.dispose();
      ctrl.current = null;
      document.documentElement.classList.remove('nt-landing-active');
    };
  }, []);

  useEffect(() => {
    ctrl.current?.setOptions({ palette, density, motionSpeed });
  }, [palette, density, motionSpeed]);

  const go = (i: number) => (e: MouseEvent) => {
    e.preventDefault();
    ctrl.current?.goTo(i);
  };
  const launch = (e: MouseEvent) => {
    if (!onLaunch) return;
    // NavTrace integration: modified clicks (Cmd/Ctrl/Shift/Alt) follow launchHref natively (new tab/window).
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onLaunch();
  };

  return (
    <div ref={rootRef} className="nt-root">
      <canvas ref={canvasRef} aria-hidden="true" className="nt-canvas" />
      {fallback && <div aria-hidden="true" className="nt-fallback" />}
      <div aria-hidden="true" className="nt-vignette" />

      <header className="nt-header">
        <a href="#origin" onClick={go(0)} aria-label="NavTrace home" className="nt-wordmark">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <line x1="9" y1="16" x2="9" y2="9" stroke="#F5F5F7" strokeWidth="1.2" />
            <line x1="9" y1="9" x2="4" y2="3" stroke="#F5F5F7" strokeWidth="1.2" />
            <line x1="9" y1="9" x2="14" y2="3" stroke="#F5F5F7" strokeWidth="1.2" />
            <circle cx="9" cy="16" r="1.8" fill="#F5F5F7" />
            <circle cx="4" cy="3" r="1.8" fill="#7296FF" />
            <circle cx="14" cy="3" r="1.8" fill="#FF6537" />
          </svg>
          <span>NavTrace</span>
        </a>
        <nav data-navlinks="" aria-label="Chapters" className="nt-navlinks">
          <a href="#branches" onClick={go(1)} className="nt-navlink">Branches</a>
          <a href="#time" onClick={go(2)} className="nt-navlink">Time machine</a>
          <a href="#recovery" onClick={go(3)} className="nt-navlink">Recovery</a>
          <a href="#whatif" onClick={go(4)} className="nt-navlink">What-if</a>
        </nav>
        <a href={launchHref} onClick={launch} className="nt-header-cta">Launch NavTrace</a>
      </header>

      <div data-railwrap="" className="nt-rail">
        {RAIL.map((r, i) => (
          <button key={r.name} type="button" data-rail={i} onClick={go(i)} aria-label={r.aria} className="nt-rail-btn">
            <span data-rname="" className="nt-rail-name">{r.name}</span>
            <span data-rnum="" className="nt-rail-num">{String(i + 1).padStart(2, '0')}</span>
            <span data-rline="" className="nt-rail-line" />
          </button>
        ))}
      </div>

      <main>
        {/* 01 — Origin */}
        <section id="origin" aria-label="Origin" className="nt-section">
          <div className="nt-stage nt-stage--origin">
            <div data-ch="0" data-rv="0" className="nt-reveal nt-pill nt-pill--hero">
              <span className="nt-dot nt-dot--orange" />
              <span>Intelligent browser history engine</span>
            </div>
            <h1 data-ch="0" data-rv="1" className="nt-reveal nt-h1">History is no longer<br />a straight line.</h1>
            <p data-ch="0" data-rv="2" className="nt-reveal nt-hero-sub">
              Explore alternative paths, revisit any moment, and recover your browsing journey with a new kind of navigation engine.
            </p>
            <div data-ch="0" data-rv="3" className="nt-reveal nt-ctas nt-ctas--hero">
              <a href={launchHref} onClick={launch} className="nt-btn-primary">
                <span>Launch NavTrace</span>
                <span className="nt-btn-icon">→</span>
              </a>
              <a href="#branches" onClick={go(1)} className="nt-btn-secondary">Explore the experience</a>
            </div>
            <div data-ch="0" data-rv="4" data-scrollind="" className="nt-reveal nt-scroll">
              <span className="nt-scroll-label">Scroll to explore</span>
              <span className="nt-scroll-track"><span data-scrollbar="" className="nt-scroll-thumb" /></span>
            </div>
          </div>
        </section>

        {/* 02 — Branching history */}
        <section id="branches" aria-label="Branching history" className="nt-section">
          <div className="nt-stage nt-stage--branches">
            <div className="nt-col-branches-a">
              <div data-ch="1" data-rv="0" className="nt-reveal nt-label"><span className="nt-rule" /><span>02 — Branching history</span></div>
              <h2 data-ch="1" data-rv="1" className="nt-reveal nt-h2">One decision.<br /><span className="nt-muted">Infinite directions.</span></h2>
            </div>
            <div className="nt-col-branches-b">
              <p data-ch="1" data-rv="2" className="nt-reveal nt-body">
                Go back and choose a different page, and the path you left stays intact. NavTrace keeps every abandoned forward route as its own branch, ready to restore, switch to, or explore further.
              </p>
              <div data-ch="1" data-rv="3" className="nt-reveal nt-ledger">
                <div className="nt-ledger-row"><span>Restore</span><span className="nt-dim">abandoned paths</span></div>
                <div className="nt-ledger-row"><span>Switch</span><span className="nt-dim">between branches</span></div>
                <div className="nt-ledger-row nt-ledger-row--last"><span>Nest</span><span className="nt-dim">branches within branches</span></div>
              </div>
            </div>
          </div>
        </section>

        {/* 03 — Browser time machine */}
        <section id="time" aria-label="Browser time machine" className="nt-section">
          <div className="nt-stage nt-stage--time">
            <div className="nt-col-time-a">
              <div data-ch="2" data-rv="0" className="nt-reveal nt-label"><span className="nt-rule" /><span>03 — Browser time machine</span></div>
              <h2 data-ch="2" data-rv="1" className="nt-reveal nt-h2">Revisit<br /><span className="nt-muted">any moment.</span></h2>
            </div>
            <div className="nt-col-time-b">
              <p data-ch="2" data-rv="2" className="nt-reveal nt-body">
                Step to any recorded event and see the whole session as it was: open tabs, current pages, back and forward histories, archived branches. Looking back never changes the present.
              </p>
              <div data-ch="2" data-rv="3" className="nt-reveal nt-tags"><span>Deterministic event log</span><span>Checkpoint replay</span></div>
            </div>
          </div>
        </section>

        {/* 04 — Self-healing state */}
        <section id="recovery" aria-label="Self-healing and state recovery" className="nt-section">
          <div className="nt-stage nt-stage--recovery">
            <div className="nt-col-recovery">
              <div data-ch="3" data-rv="0" className="nt-reveal nt-label"><span className="nt-rule" /><span>04 — Self-healing state</span></div>
              <h2 data-ch="3" data-rv="1" className="nt-reveal nt-h2">Find your<br /><span className="nt-muted">way back.</span></h2>
              <p data-ch="3" data-rv="2" className="nt-reveal nt-body nt-body--recovery">
                NavTrace checks its own state after every action. When something doesn’t add up, it rebuilds a verified session from the event history. If only part of it can be verified, it offers that prefix for recovery, with your approval.
              </p>
              <ol data-ch="3" data-rv="3" className="nt-reveal nt-steps">
                <li className="nt-step"><span className="nt-step-num nt-step-num--1">01</span><span className="nt-step-name">Detect</span><span className="nt-dim">an inconsistent state</span></li>
                <li className="nt-step"><span className="nt-step-num nt-step-num--2">02</span><span className="nt-step-name">Replay</span><span className="nt-dim">the recorded events</span></li>
                <li className="nt-step nt-step--last"><span className="nt-step-num nt-step-num--3">03</span><span className="nt-step-name">Restore</span><span className="nt-dim">a verified session</span></li>
              </ol>
            </div>
          </div>
        </section>

        {/* 05 — What-if navigation */}
        <section id="whatif" aria-label="What-if navigation" className="nt-section">
          <div className="nt-stage nt-stage--whatif">
            <div className="nt-col-center">
              <div data-ch="4" data-rv="0" className="nt-reveal nt-label nt-label--whatif">
                <span className="nt-rule" /><span>05 — What-if navigation</span><span className="nt-rule" />
              </div>
              <h2 data-ch="4" data-rv="1" className="nt-reveal nt-h2 nt-h2--whatif">What if you took<br /><span className="nt-muted">a different path?</span></h2>
              <p data-ch="4" data-rv="2" className="nt-reveal nt-body nt-body--whatif">
                Fork an independent session from any verified point in history. Make different choices, compare the outcomes, and keep the original exactly as it was.
              </p>
            </div>
            <div data-ch="4" data-rv="3" className="nt-reveal nt-fork-labels">
              <span className="nt-fork-label"><span className="nt-dot nt-dot--blue" />Original session</span>
              <span className="nt-fork-label">Forked session<span className="nt-dot nt-dot--orange" /></span>
            </div>
          </div>
        </section>

        {/* 06 — Local by design */}
        <section id="local" aria-label="Local by design" className="nt-section">
          <div className="nt-stage nt-stage--local">
            <div data-ch="5" data-rv="0" className="nt-reveal nt-local-label">06 — Local by design</div>
            <p data-ch="5" data-rv="1" className="nt-reveal nt-local-text">
              Sessions persist on your device.<br /><span className="nt-muted">Nothing leaves unless you export it.</span>
            </p>
          </div>
        </section>

        {/* 07 — The navigation universe */}
        <section id="universe" aria-label="The navigation universe" className="nt-section nt-section--last">
          <div className="nt-stage nt-stage--universe">
            <div className="nt-col-center">
              <div data-ch="6" data-rv="0" className="nt-reveal nt-pill nt-pill--universe">
                <span className="nt-dot nt-dot--violet" />
                <span>The navigation universe</span>
              </div>
              <h2 data-ch="6" data-rv="1" className="nt-reveal nt-h2--universe">Your history is a universe<br /><span className="nt-muted">of possibilities.</span></h2>
            </div>
            <div className="nt-col-center nt-col-center--full">
              <p data-ch="6" data-rv="2" className="nt-reveal nt-body nt-body--universe">
                Branches, checkpoints, forked sessions and their lineage, held together by one navigation engine you can explore, replay and verify.
              </p>
              <div data-ch="6" data-rv="3" className="nt-reveal nt-ctas nt-ctas--universe">
                <a href={launchHref} onClick={launch} className="nt-btn-primary">
                  <span>Enter NavTrace</span>
                  <span className="nt-btn-icon">→</span>
                </a>
                <a href="#origin" onClick={go(0)} className="nt-btn-secondary">Return to the origin</a>
              </div>
              <footer data-ch="6" data-rv="4" className="nt-reveal nt-footer">
                <span>NavTrace — Intelligent browser history and tab cycle engine</span>
                <span>A modeled navigation engine. Records stay local unless exported.</span>
              </footer>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export default NavTraceLanding;
