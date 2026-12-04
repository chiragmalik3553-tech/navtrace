import { useMemo, type ReactNode } from 'react';
import {
  AppWindow, ArrowRight, CircleAlert, CircleCheck, CirclePlay, CircleX, GitBranch, GitFork, History, LifeBuoy, ScrollText, type LucideIcon,
} from 'lucide-react';
import { useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { commandLabel, displayUrl, pad } from '../../engine-bridge/selectors';
import { Button, OutcomeBadge, Panel, cx } from '../../components/ui';
import { CommandTag } from '../events/EventRows';
import { NavGraph } from '../graph/NavGraph';
import { buildTabGraph } from '../graph/layout';
import { useUI, type ScreenId } from '../workspace/uiStore';
import './overview.css';

const CAPS: Array<{ id: ScreenId; icon: LucideIcon; title: string; body: string }> = [
  { id: 'branching', icon: GitBranch, title: 'Branching history', body: 'Forward paths you abandon are archived as branches, never discarded.' },
  { id: 'replay', icon: History, title: 'Time Machine', body: 'Reconstruct the whole session at any recorded event position.' },
  { id: 'recovery', icon: LifeBuoy, title: 'Recovery Lab', body: 'Corrupt an isolated copy and watch verified recovery from the log.' },
  { id: 'whatif', icon: GitFork, title: 'What-if navigation', body: 'Fork from a verified point, choose differently, compare outcomes.' },
];

export function OverviewScreen() {
  const { session, snapshot, events, consistency } = useWorkspace();
  const { go, set } = useUI();
  const graph = useMemo(() => buildTabGraph(snapshot, snapshot.activeTabId), [snapshot]);
  const recent = events.slice(-7).reverse();
  const cur = snapshot.entries[snapshot.tabs[snapshot.activeTabId]?.currentEntryId];
  const v = consistency.kind === 'CONSISTENT'
    ? { icon: CircleCheck, label: 'Consistent', tone: 'success' }
    : consistency.kind === 'REJECTED' ? { icon: CircleX, label: 'Last command rejected', tone: 'danger' }
      : { icon: CircleAlert, label: consistency.kind === 'CORRUPTED' ? 'Corruption detected' : 'Recovery available', tone: 'warning' };
  const VIcon = v.icon;

  const stats: Array<{ label: string; value: ReactNode; to: ScreenId; hint: string }> = [
    { label: 'Open tabs', value: snapshot.ring.length, to: 'browser', hint: 'in the circular tab list' },
    { label: 'Navigation entries', value: Object.keys(snapshot.entries).length, to: 'inspector', hint: 'in the entry index' },
    { label: 'Archived branches', value: snapshot.archived.length, to: 'branching', hint: 'preserved forward paths' },
    { label: 'Recorded events', value: events.length, to: 'events', hint: 'immutable, in order' },
  ];

  return (
    <div className="ntw-overview">
      <section className="ntw-ov-hero">
        <div className="ntw-ov-hero-text">
          <div className="ntw-eyebrow mono">Session · {session.kind === 'alternative' ? `what-if of ${session.parentName}` : 'original'}</div>
          <h1>{session.name}</h1>
          <p className="ntw-ov-meta mono">
            {session.unsaved ? 'not saved' : `rev ${session.revision}`} · {events.length} events · digest {snapshot.digest}
          </p>
          <p className="ntw-ov-intro">
            A modeled browser session. Every command is recorded in order and validated before it changes state, so the session can be replayed, forked and recovered.
            {cur && <> Active tab <span className="mono">{snapshot.activeTabId}</span> is on <span className="mono">{displayUrl(cur.url)}</span>.</>}
          </p>
        </div>
        <div className="ntw-ov-cta">
          <Button variant="primary" icon={CirclePlay} onClick={() => set({ demo: { active: true, step: 0, ran: [], busy: false } })}>Run guided demo</Button>
          <Button icon={AppWindow} onClick={() => go('browser')}>Start exploring</Button>
        </div>
      </section>

      <div className="ntw-ov-stats">
        {stats.map((s) => (
          <button key={s.label} type="button" className="ntw-stat" onClick={() => go(s.to)}>
            <span className="ntw-stat-label">{s.label}</span>
            <span className="ntw-stat-value tnum">{s.value}</span>
            <span className="ntw-stat-hint">{s.hint}</span>
          </button>
        ))}
        <button type="button" className={cx('ntw-stat', `is-${v.tone}`)} onClick={() => go(consistency.kind === 'CONSISTENT' ? 'inspector' : 'recovery')}>
          <span className="ntw-stat-label">Latest validation</span>
          <span className="ntw-stat-value ntw-stat-status"><VIcon size={18} strokeWidth={2} />{v.label}</span>
          <span className="ntw-stat-hint">after event #{events.length}</span>
        </button>
      </div>

      <div className="ntw-ov-grid">
        <Panel icon={GitBranch} title="Navigation graph" meta={`${snapshot.activeTabId} · active tab`}
          actions={<Button size="sm" variant="ghost" iconRight={ArrowRight} onClick={() => go('branching')}>Branching history</Button>}
          bodyClassName="ntw-ov-graph">
          {graph.nodes.length ? (
            <NavGraph nodes={graph.nodes} edges={graph.edges} variant="preview" fitKey={`${snapshot.activeTabId}-${graph.nodes.length}`} ariaLabel="Navigation graph preview for the active tab" />
          ) : <p className="muted">No navigation yet.</p>}
          <div className="ntw-legend ntw-ov-legend">
            <span><i className="is-active" />Active path</span>
            <span><i className="is-forward" />Forward</span>
            <span><i className="is-archived" />Archived</span>
          </div>
        </Panel>

        <Panel icon={ScrollText} title="Recent events" meta={`${events.length} total`}
          actions={<Button size="sm" variant="ghost" iconRight={ArrowRight} onClick={() => go('events')}>Event log</Button>}
          bodyClassName="ntw-ov-events">
          {recent.length === 0 && <p className="muted">No events yet. Open the simulator or run the guided demo.</p>}
          <ul>
            {recent.map((e) => (
              <li key={e.seq}>
                <span className="mono dim tnum">#{pad(e.seq, 3)}</span>
                <CommandTag name={e.command.type} />
                <span className="mono ntw-ov-arg">{commandLabel(e.command) || <span className="dim">{e.tabId}</span>}</span>
                <OutcomeBadge outcome={e.outcome} />
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="ntw-ov-caps">
        {CAPS.map((c) => {
          const Icon = c.icon;
          return (
            <button key={c.id} type="button" className="ntw-cap" onClick={() => go(c.id)}>
              <Icon size={16} strokeWidth={1.75} />
              <span className="ntw-cap-title">{c.title}</span>
              <span className="ntw-cap-body">{c.body}</span>
              <ArrowRight size={14} className="ntw-cap-arrow" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
