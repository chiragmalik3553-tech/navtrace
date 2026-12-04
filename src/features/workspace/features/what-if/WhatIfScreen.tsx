import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppWindow, GitCompare, GitFork, Link2, Unlink } from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { EntryId, SessionComparison, SessionMeta, SessionSnapshot } from '../../engine-bridge/types';
import { commandLabel, displayUrl } from '../../engine-bridge/selectors';
import { Badge, Banner, Button, EmptyState, EntryChip, Panel, ScreenHeader, Spinner, cx } from '../../components/ui';
import { CommandTag } from '../events/EventRows';
import { NavGraph } from '../graph/NavGraph';
import { buildComparisonGraph } from '../graph/layout';
import { useUI } from '../workspace/uiStore';
import './whatif.css';

export function WhatIfScreen() {
  const adapter = useAdapter();
  const { session, events } = useWorkspace();
  const { ui, set, go, toast } = useUI();
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [parentId, setParentId] = useState(session.id);
  const parent = sessions.find((s) => s.id === parentId) ?? session;
  const max = parent.id === session.id ? events.length : parent.eventCount;
  const [pos, setPos] = useState(Math.min(ui.whatIf.forkPosition ?? events.length, max));
  const [name, setName] = useState('');
  const [cmpA, setCmpA] = useState('');
  const [cmpB, setCmpB] = useState('');
  const cmp = ui.whatIf.comparison;
  const busy = ui.whatIf.busy;

  const refresh = useCallback(() => adapter.listSessions().then(setSessions), [adapter]);
  useEffect(() => { void refresh(); }, [refresh, session.id]);
  useEffect(() => { setPos((p) => Math.min(p, max)); }, [max]);
  useEffect(() => {
    if (!name) setName(`what-if-${sessions.filter((s) => s.kind === 'alternative').length + 1}`);
  }, [sessions, name]);
  useEffect(() => {
    if (cmp) { setCmpA(cmp.a.id); setCmpB(cmp.b.id); }
  }, [cmp]);

  const fail = (what: string, e: unknown) => {
    set((s) => ({ whatIf: { ...s.whatIf, busy: false } }));
    toast(`${what}: ${(e as Error).message}`, 'danger');
  };
  const create = async () => {
    set((s) => ({ whatIf: { ...s.whatIf, busy: true } }));
    try {
      const meta = await adapter.fork(pos, name.trim() || 'what-if', parentId);
      const c = await adapter.compare(parentId, meta.id);
      set((s) => ({ whatIf: { ...s.whatIf, busy: false, forkPosition: pos, comparison: c } }));
      setName('');
      void refresh();
      toast(`Created “${meta.name}” from ${parent.name} @ #${pos}`, 'violet');
    } catch (e) { fail('Not created', e); }
  };
  const compare = async () => {
    if (!cmpA || !cmpB || cmpA === cmpB) return;
    set((s) => ({ whatIf: { ...s.whatIf, busy: true } }));
    try {
      const c = await adapter.compare(cmpA, cmpB);
      set((s) => ({ whatIf: { ...s.whatIf, busy: false, comparison: c } }));
    } catch (e) { fail('Not compared', e); }
  };
  const open = async (id: string) => {
    try {
      await adapter.loadSession(id);
      go('browser');
    } catch (e) { toast(`Not opened: ${(e as Error).message}`, 'danger'); }
  };

  const forkEvent = parent.id === session.id && pos > 0 ? events[pos - 1] : null;
  const loadable = sessions.filter((s) => s.health === 'HEALTHY');

  return (
    <div className="ntw-whatif">
      <ScreenHeader icon={GitFork} title="What-if Navigation"
        description="Fork an independent session from a verified point in history, make different choices, and compare. The original is never modified. Sessions are not merged or rebased." />

      <div className="ntw-wi-grid">
        <div className="ntw-wi-side">
          <Panel title="Create an alternative" icon={GitFork} tone="violet" bodyClassName="ntw-wi-form">
            <label className="ntw-field">
              <span>Parent session</span>
              <select className="ntw-select" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                {(loadable.length ? loadable : [session]).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}{s.kind === 'alternative' ? ' (alternative)' : ''}</option>
                ))}
              </select>
            </label>
            <label className="ntw-field">
              <span>Fork position <span className="mono dim">#{pos} of {max}</span></span>
              <input type="range" min={0} max={max} value={pos} onChange={(e) => setPos(Number(e.target.value))} className="ntw-range" aria-valuetext={`Position ${pos}`} />
            </label>
            <div className="ntw-wi-forkevent">
              {pos === 0 ? <span className="muted">Initial state — before any command.</span> : forkEvent ? (
                <>
                  <span className="mono dim">after #{forkEvent.seq}</span>
                  <CommandTag name={forkEvent.command.type} />
                  <span className="mono ntw-wi-arg">{commandLabel(forkEvent.command)}</span>
                </>
              ) : <span className="muted">after event #{pos} of {parent.name}</span>}
              {parent.health === 'HEALTHY'
                ? <Badge tone="success" title="The parent verified by replay; the fork re-verifies it before creating the alternative">Verified</Badge>
                : <Badge tone="danger" title="The parent failed verification; forking it is refused">Unverified</Badge>}
            </div>
            <label className="ntw-field">
              <span>Alternative name</span>
              <input className="ntw-textfield" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            </label>
            <Button variant="violet" icon={GitFork} onClick={create} loading={busy} disabled={!name.trim()}>Create alternative</Button>
            <p className="ntw-wi-note dim">Replays {pos} verified events into a new, independent session with recorded lineage.</p>
          </Panel>

          <Panel title="Compare any two sessions" icon={GitCompare} bodyClassName="ntw-wi-form">
            <label className="ntw-field"><span>Session A</span>
              <select className="ntw-select" value={cmpA} onChange={(e) => setCmpA(e.target.value)}>
                <option value="">Choose…</option>
                {loadable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label className="ntw-field"><span>Session B</span>
              <select className="ntw-select" value={cmpB} onChange={(e) => setCmpB(e.target.value)}>
                <option value="">Choose…</option>
                {loadable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <Button icon={GitCompare} onClick={compare} disabled={!cmpA || !cmpB || cmpA === cmpB || busy}>Compare</Button>
          </Panel>
        </div>

        <div className="ntw-wi-main">
          {busy && !cmp ? (
            <Panel><div className="ntw-wi-busy"><Spinner label="Replaying verified events and building the alternative…" /></div></Panel>
          ) : !cmp ? (
            <Panel>
              <EmptyState icon={GitFork} title="No comparison yet">
                Pick a verified position on the left and create an alternative, or compare two saved sessions.
              </EmptyState>
            </Panel>
          ) : (
            <Comparison c={cmp} busy={busy} onOpen={open} />
          )}
        </div>
      </div>
    </div>
  );
}

function Comparison({ c, busy, onOpen }: { c: SessionComparison; busy: boolean; onOpen: (id: string) => void }) {
  const graph = useMemo(() => buildComparisonGraph(c), [c]);
  const curA = c.snapshotA.entries[c.snapshotA.tabs[c.tabId]?.currentEntryId ?? ''];
  const curB = c.snapshotB.entries[c.snapshotB.tabs[c.tabId]?.currentEntryId ?? ''];
  const div = c.divergenceEntryId ? c.snapshotA.entries[c.divergenceEntryId] : null;
  const chips = (ids: EntryId[], snap: SessionSnapshot, tone: 'blue' | 'violet' | 'ember') =>
    ids.length ? ids.slice(0, 8).map((id) => <EntryChip key={id} id={id} title={snap.entries[id]?.title} tone={tone} />).concat(ids.length > 8 ? [<span key="more" className="dim mono">+{ids.length - 8}</span>] : [])
      : [<span key="none" className="dim">none</span>];

  return (
    <div className={cx('ntw-wi-cmp', busy && 'is-busy')}>
      <div className="ntw-wi-split">
        <SideCard side="a" meta={c.a} current={curA} snap={c.snapshotA} onOpen={onOpen} />
        <SideCard side="b" meta={c.b} current={curB} snap={c.snapshotB} onOpen={onOpen} />
      </div>

      {c.lineage === 'DERIVED' ? (
        <Banner tone="violet" icon={Link2} title={`Lineage recorded · ${c.b.parentId === c.a.id ? c.b.name : c.a.name} was forked from ${c.b.parentId === c.a.id ? c.a.name : c.b.name} at #${c.divergenceSeq}`}>
          The shared trunk is real ancestry: both sessions replay the same verified events up to the fork.
          {c.relationship && <> Evidence: <span className="mono">{c.relationship.ancestry}</span>.</>}
        </Banner>
      ) : (
        <Banner tone="warning" icon={Unlink} title="Independent sessions · no recorded ancestry">
          Matching entries below are equivalent content only. They do not imply a shared history.
          {c.relationship && <> Engine verdict: <span className="mono">{c.relationship.kind}</span>.</>}
        </Banner>
      )}

      <Panel title="Divergence" meta={`${c.tabId} · active path`} bodyClassName="ntw-wi-graph"
        actions={<div className="ntw-legend"><span><i className="is-shared" />{c.lineage === 'DERIVED' ? 'Shared' : 'Equivalent'}</span><span><i className="is-active" />{c.a.name}</span><span><i className="is-violet" />{c.b.name}</span></div>}>
        {graph.nodes.length ? <NavGraph nodes={graph.nodes} edges={graph.edges} fitKey={`${c.a.id}-${c.b.id}-${graph.nodes.length}`} ariaLabel="Comparison of the two sessions' active paths" />
          : <EmptyState icon={GitCompare} title="No common tab to compare" />}
      </Panel>

      <div className="ntw-wi-diff">
        <DiffCell label={c.lineage === 'DERIVED' ? 'Shared history' : 'Equivalent prefix'}>
          <span className="ntw-wi-big tnum">{c.sharedPath.length}</span> <span className="muted">entries on the {c.tabId} path{c.divergenceSeq != null ? `, through #${c.divergenceSeq}` : ''}</span>
        </DiffCell>
        <DiffCell label="Divergence point">
          {div ? <EntryChip id={div.id} title={div.title} /> : <span className="dim">No common prefix</span>}
        </DiffCell>
        <DiffCell label="Current page">
          <div className="ntw-wi-cur"><span className="ntw-wi-dot is-a" /><span className="mono">{curA ? displayUrl(curA.url) : '—'}</span></div>
          <div className="ntw-wi-cur"><span className="ntw-wi-dot is-b" /><span className="mono">{curB ? displayUrl(curB.url) : '—'}</span></div>
          {curA && curB && curA.url === curB.url && <span className="dim">Same page on both sides</span>}
        </DiffCell>
        <DiffCell label={`Only in ${c.a.name}`} tone="a">{chips(c.onlyA, c.snapshotA, 'blue')}</DiffCell>
        <DiffCell label={`Only in ${c.b.name}`} tone="b">{chips(c.onlyB, c.snapshotB, 'violet')}</DiffCell>
        <DiffCell label="Open tabs">
          <span className="mono">{c.snapshotA.ring.length} vs {c.snapshotB.ring.length}</span>
          {c.tabsOnlyA.map((t) => <Badge key={`a${t}`} tone="blue">− {t}</Badge>)}
          {c.tabsOnlyB.map((t) => <Badge key={`b${t}`} tone="violet">+ {t}</Badge>)}
          {!c.tabsOnlyA.length && !c.tabsOnlyB.length && <span className="dim">same tab ids</span>}
        </DiffCell>
        <DiffCell label="Archived branches">
          {c.archivedOnlyA.map((b) => <Badge key={`a${b}`} tone="ember">{b} · only in A</Badge>)}
          {c.archivedOnlyB.map((b) => <Badge key={`b${b}`} tone="ember">{b} · only in B</Badge>)}
          {!c.archivedOnlyA.length && !c.archivedOnlyB.length && <span className="dim">identical</span>}
        </DiffCell>
      </div>
    </div>
  );
}

function SideCard({ side, meta, current, snap, onOpen }: {
  side: 'a' | 'b'; meta: SessionMeta; current?: SessionSnapshot['entries'][string]; snap: SessionSnapshot; onOpen: (id: string) => void;
}) {
  return (
    <div className={cx('ntw-wi-card', `is-${side}`)}>
      <div className="ntw-wi-card-top">
        <span className="ntw-wi-dot" />
        <span className="ntw-wi-card-name">{meta.name}</span>
        <Badge tone={meta.kind === 'alternative' ? 'violet' : 'blue'}>{meta.kind}</Badge>
      </div>
      <div className="ntw-wi-card-meta mono">
        {meta.eventCount} events · {snap.ring.length} tabs · {snap.archived.length} archived
        {meta.parentName && <> · from {meta.parentName} @#{meta.forkedAtSeq}</>}
      </div>
      <div className="ntw-wi-card-cur">{current ? <><span className="mono dim">{current.id}</span> {current.title}</> : '—'}</div>
      <Button size="sm" variant="ghost" icon={AppWindow} onClick={() => onOpen(meta.id)}>Open in simulator</Button>
    </div>
  );
}

function DiffCell({ label, children, tone }: { label: string; children: ReactNode; tone?: 'a' | 'b' }) {
  return (
    <div className={cx('ntw-wi-cell', tone && `is-${tone}`)}>
      <span className="ntw-wi-cell-label">{label}</span>
      <div className="ntw-wi-cell-body">{children}</div>
    </div>
  );
}
