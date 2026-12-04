import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronsLeft, ChevronsRight, GitFork, History, Pause, Play, Radio, StepBack, StepForward } from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { EventView, SessionSnapshot } from '../../engine-bridge/types';
import { commandLabel, displayUrl, pad } from '../../engine-bridge/selectors';
import { Button, CheckMark, EntryChip, IconButton, KV, OutcomeBadge, Panel, ScreenHeader, Segmented, Spinner, cx } from '../../components/ui';
import { CommandTag } from '../events/EventRows';
import { NavGraph } from '../graph/NavGraph';
import { buildTabGraph } from '../graph/layout';
import { useUI } from '../workspace/uiStore';
import './replay.css';

const ABBR: Record<string, string> = {
  VISIT: 'VIS', BACK: 'BCK', FORWARD: 'FWD', OPEN_TAB: 'OPN', CLOSE_TAB: 'CLS', SWITCH_TAB: 'SWT', NEXT_TAB: 'NXT', PREVIOUS_TAB: 'PRV', RESTORE_BRANCH: 'RST',
};

export function TimeMachineScreen() {
  const adapter = useAdapter();
  const { events, session } = useWorkspace();
  const { ui, set, go } = useUI();
  const N = events.length;
  const pos = Math.max(0, Math.min(N, ui.replayPosition ?? N));
  const setPos = (p: number) => set({ replayPosition: Math.max(0, Math.min(N, p)) });
  const [snap, setSnap] = useState<SessionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [pos]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<'0.5' | '1' | '2' | '4'>('1');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    adapter.getStateAt(pos).then(
      (s) => { if (alive) { setSnap(s); setLoading(false); } },
      (e: unknown) => { if (alive) { setSnap(null); setLoading(false); setError(e instanceof Error ? e.message : String(e)); } },
    );
    return () => { alive = false; };
  }, [adapter, pos, N]);

  useEffect(() => {
    if (!playing) return;
    if (pos >= N) { setPlaying(false); return; }
    const t = setTimeout(() => setPos(pos + 1), 720 / Number(speed));
    return () => clearTimeout(t);
  }, [playing, pos, speed, N]); // eslint-disable-line react-hooks/exhaustive-deps

  const ev = pos > 0 ? events[pos - 1] : null;
  const graph = useMemo(() => (snap ? buildTabGraph(snap, snap.activeTabId, { tone: 'replay' }) : { nodes: [], edges: [] }), [snap]);
  const tab = snap?.tabs[snap.activeTabId];

  return (
    <div className="ntw-replay">
      <ScreenHeader icon={History} title="Time Machine"
        description="Reconstruct the modeled session at any recorded event position. Scrubbing is read-only and never changes the live session."
        actions={<Button icon={Radio} onClick={() => go('browser')}>Return to live</Button>} />

      <div className="ntw-replay-banner" role="status">
        <History size={15} strokeWidth={1.75} />
        <strong>Replay · read-only</strong>
        <span>Inspecting position <span className="mono">#{pad(pos)}</span> of <span className="mono">{pad(N)}</span>. The live session stays at <span className="mono">#{pad(N)}</span>.</span>
        {loading && <Spinner label="Reconstructing…" />}
        {error && <span className="ntw-reason is-bad">Replay failed: {error}</span>}
      </div>

      <Panel tone="violet" title="Timeline" meta="positions are event sequence numbers, not timestamps" className="ntw-tl-panel"
        actions={
          <div className="ntw-tl-controls">
            <IconButton icon={ChevronsLeft} label="Go to initial state" size="sm" onClick={() => setPos(0)} disabled={pos === 0} />
            <IconButton icon={StepBack} label="Previous event" size="sm" onClick={() => setPos(pos - 1)} disabled={pos === 0} />
            <button type="button" className="ntw-play" onClick={() => { if (pos >= N) setPos(0); setPlaying(!playing); }} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <IconButton icon={StepForward} label="Next event" size="sm" onClick={() => setPos(pos + 1)} disabled={pos >= N} />
            <IconButton icon={ChevronsRight} label="Go to latest event" size="sm" onClick={() => setPos(N)} disabled={pos >= N} />
            <Segmented size="sm" label="Playback speed" value={speed} onChange={setSpeed}
              options={['0.5', '1', '2', '4'].map((v) => ({ value: v as '0.5' | '1' | '2' | '4', label: `${v}×` }))} />
            <span className="ntw-tl-pos mono"><b>{pad(pos)}</b> / {pad(N)}</span>
          </div>
        }>
        <Timeline events={events} pos={pos} onChange={(p) => { setPlaying(false); setPos(p); }} />
      </Panel>

      <div className="ntw-replay-grid">
        <Panel title={`Tabs at #${pos}`} meta={snap ? `${snap.ring.length} open` : ''}>
          {snap && (
            <ul className="ntw-rp-tabs">
              {snap.ring.map((t) => {
                const e = snap.entries[snap.tabs[t].currentEntryId];
                const on = t === snap.activeTabId;
                return (
                  <li key={t} className={cx(on && 'is-on')}>
                    <span className="mono ntw-rp-tabid">{t}</span>
                    <span className="ntw-rp-tabtitle">{e?.title}</span>
                    {on && <span className="mono ntw-rp-active">active</span>}
                  </li>
                );
              })}
            </ul>
          )}
          {snap && <div className="ntw-rp-ring mono">{snap.ring.join(' ⇄ ')} ⇄ ↺</div>}
          {snap && <div className="ntw-rp-archived">{snap.archived.length} archived {snap.archived.length === 1 ? 'branch' : 'branches'}</div>}
        </Panel>

        <Panel title={`Stacks · ${snap?.activeTabId ?? ''}`} meta="top first">
          {snap && tab && (
            <div className="ntw-rp-stacks">
              <div className="ntw-rp-col">
                <span className="ntw-rp-label">Back</span>
                {tab.back.length ? [...tab.back].reverse().map((id, i) => <EntryChip key={id} id={id} title={snap.entries[id]?.title} tone="violet" top={i === 0} />) : <span className="dim mono ntw-rp-empty">empty</span>}
              </div>
              <div className="ntw-rp-col is-current">
                <span className="ntw-rp-label">Current</span>
                <div className="ntw-rp-current">
                  <span className="mono">{tab.currentEntryId}</span>
                  <span>{snap.entries[tab.currentEntryId]?.title}</span>
                  <span className="mono dim">{displayUrl(snap.entries[tab.currentEntryId]?.url ?? '')}</span>
                </div>
              </div>
              <div className="ntw-rp-col">
                <span className="ntw-rp-label">Forward</span>
                {tab.forward.length ? [...tab.forward].reverse().map((id, i) => <EntryChip key={id} id={id} title={snap.entries[id]?.title} tone="violet" top={i === 0} />) : <span className="dim mono ntw-rp-empty">empty</span>}
              </div>
            </div>
          )}
        </Panel>

        <Panel title={ev ? `Event #${ev.seq}` : 'Initial state'} meta={ev ? ev.command.type : 'position 0'}>
          {ev ? (
            <div className="ntw-rp-event">
              <div className="ntw-result-cmd"><CommandTag name={ev.command.type} /><span className="mono ntw-result-arg">{commandLabel(ev.command)}</span></div>
              <KV rows={[
                ['Outcome', <OutcomeBadge outcome={ev.outcome} />],
                ['Tab', <span className="mono">{ev.tabId ?? '—'}</span>],
                ['Structural', <CheckMark result={ev.structural} />],
                ['Transition', <CheckMark result={ev.transition} />],
                ['Reason', ev.reason ?? <span className="dim">—</span>],
                ['Digest after', <span className="mono">{ev.digestAfter}</span>],
              ]} />
            </div>
          ) : <p className="muted" style={{ fontSize: 12.5 }}>{session.kind === 'alternative' ? `Fork state: event 0 of this alternative (#${session.forkedAtSeq} of ${session.parentName}).` : 'Before any command: the session’s initial state.'}</p>}
          <Button variant="violet" icon={GitFork} className="ntw-rp-fork"
            onClick={() => { set({ whatIf: { ...ui.whatIf, forkPosition: pos, comparison: null } }); go('whatif'); }}>
            Fork from #{pos}
          </Button>
        </Panel>
      </div>

      <Panel tone="violet" title={`Navigation graph at #${pos}`} meta={snap?.activeTabId} bodyClassName="ntw-rp-graph">
        {graph.nodes.length > 0 && (
          <NavGraph nodes={graph.nodes} edges={graph.edges} fitKey={`${pos}`} ariaLabel={`Navigation graph at event ${pos}`} />
        )}
      </Panel>
    </div>
  );
}

function Timeline({ events, pos, onChange }: { events: EventView[]; pos: number; onChange: (p: number) => void }) {
  const N = events.length;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef(false);
  const pct = (p: number) => (N ? (p / N) * 100 : 0);
  const at = (x: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (x - r.left) / r.width)) * N);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => { drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); onChange(at(e.clientX)); };
  const move = (e: PointerEvent<HTMLDivElement>) => { if (drag.current) onChange(at(e.clientX)); };
  const up = () => { drag.current = false; };
  const key = (e: KeyboardEvent) => {
    const m: Record<string, number> = { ArrowLeft: pos - 1, ArrowRight: pos + 1, Home: 0, End: N, PageDown: pos - 5, PageUp: pos + 5 };
    if (e.key in m) { e.preventDefault(); onChange(Math.max(0, Math.min(N, m[e.key]))); }
  };
  const showAbbr = N <= 48;
  const step = N > 30 ? 10 : 5;

  return (
    <div className="ntw-tl">
      <div ref={ref} className="ntw-tl-track" role="slider" tabIndex={0} aria-label="Event position" aria-valuemin={0} aria-valuemax={N} aria-valuenow={pos}
        aria-valuetext={`Position ${pos} of ${N}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
        <div className="ntw-tl-rail" />
        <div className="ntw-tl-fill" style={{ width: `${pct(pos)}%` }} />
        <span className="ntw-tl-tick is-origin" style={{ left: '0%' }} />
        {events.map((e) => (
          <span key={e.seq} className={cx('ntw-tl-tick', `is-${e.outcome.toLowerCase()}`, e.seq <= pos && 'is-past')} style={{ left: `${pct(e.seq)}%` }}
            title={`#${e.seq} ${e.command.type} ${commandLabel(e.command)} · ${e.outcome}`} />
        ))}
        <div className="ntw-tl-handle" style={{ left: `${pct(pos)}%` }}><span className="mono">#{pos}</span></div>
        <span className="ntw-tl-live mono" style={{ left: '100%' }}>LIVE</span>
      </div>
      {showAbbr && (
        <div className="ntw-tl-abbr" aria-hidden="true">
          {events.map((e) => (
            <span key={e.seq} style={{ left: `${pct(e.seq)}%` }} className={cx('mono', e.seq === pos && 'is-on', e.outcome === 'REJECTED' && 'is-rej')}>{ABBR[e.command.type]}</span>
          ))}
        </div>
      )}
      <div className="ntw-tl-scale mono" aria-hidden="true">
        {Array.from({ length: Math.floor(N / step) + 1 }, (_, i) => i * step).map((p) => (
          <span key={p} style={{ left: `${pct(p)}%` }}>{p}</span>
        ))}
      </div>
    </div>
  );
}
