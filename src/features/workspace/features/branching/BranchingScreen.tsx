import { useEffect, useMemo, useState } from 'react';
import { GitBranch, MousePointerClick, RotateCcw, X } from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { ArchivedBranchView } from '../../engine-bridge/types';
import { depthOf, displayUrl } from '../../engine-bridge/selectors';
import { Badge, Button, EmptyState, EntryChip, IconButton, KV, Panel, ScreenHeader, Segmented, cx } from '../../components/ui';
import { NavGraph } from '../graph/NavGraph';
import { buildTabGraph } from '../graph/layout';
import { useUI } from '../workspace/uiStore';
import './branching.css';

export function BranchingScreen() {
  const adapter = useAdapter();
  const { snapshot } = useWorkspace();
  const { ui, set, toast } = useUI();
  const [tabId, setTabId] = useState(snapshot.activeTabId);
  const [explain, setExplain] = useState(true);
  const tab = snapshot.tabs[tabId] ? tabId : snapshot.activeTabId;
  useEffect(() => { if (!snapshot.tabs[tabId]) setTabId(snapshot.activeTabId); }, [snapshot, tabId]);

  const graph = useMemo(
    () => buildTabGraph(snapshot, tab, { highlightBranchId: ui.selectedBranchId, liveEdge: ui.prefs.edgeAnimation }),
    [snapshot, tab, ui.selectedBranchId, ui.prefs.edgeAnimation],
  );
  const branches = snapshot.archived.filter((b) => b.tabId === tab);
  const sel = ui.selectedEntryId ? snapshot.entries[ui.selectedEntryId] : null;
  const selNode = graph.nodes.find((n) => n.id === sel?.id);

  const restore = (b: ArchivedBranchView) => {
    if (b.tabId !== snapshot.activeTabId) adapter.execute({ type: 'SWITCH_TAB', tabId: b.tabId });
    const r = adapter.execute({ type: 'RESTORE_BRANCH', branchId: b.id });
    if (r.event.outcome === 'APPLIED') {
      toast(`Restored ${b.id}${r.event.archivedBranchId ? ` · displaced path kept as ${r.event.archivedBranchId}` : ''}`, 'success');
      set({ selectedBranchId: r.event.archivedBranchId ?? null, selectedEntryId: r.snapshot.tabs[b.tabId]?.currentEntryId ?? null });
    } else toast(`Restore ${r.event.outcome === 'REJECTED' ? 'rejected' : 'not needed'}: ${r.event.reason ?? ''}`, 'danger');
  };

  return (
    <div className="ntw-branching">
      <ScreenHeader icon={GitBranch} title="Branching History"
        description="When you go back and visit somewhere new, the forward path you left is archived as a branch instead of being thrown away."
        actions={
          <>
            <span className="muted" style={{ fontSize: 12 }}>Tab</span>
            <Segmented label="Tab" value={tab} onChange={(v) => { setTabId(v); set({ selectedEntryId: null, selectedBranchId: null }); }}
              options={snapshot.ring.map((t) => ({ value: t, label: <span className="mono">{t}{t === snapshot.activeTabId ? ' ●' : ''}</span>, title: t === snapshot.activeTabId ? 'Active tab' : undefined }))} />
          </>
        } />

      {explain && (
        <div className="ntw-explain">
          <div className="ntw-explain-diagram" aria-hidden="true">
            <div className="ntw-explain-row">
              <EntryChip id="A" tone="blue" /><span className="ntw-explain-edge is-active" />
              <EntryChip id="B" tone="blue" /><span className="ntw-explain-edge is-active" />
              <EntryChip id="D" tone="blue" className="is-current-chip" />
            </div>
            <div className="ntw-explain-branch">
              <span className="ntw-explain-elbow" />
              <EntryChip id="C" tone="ember" />
              <span className="mono ntw-explain-note">archived</span>
            </div>
          </div>
          <p>
            Visit <b>A</b>, <b>B</b>, <b>C</b> → go Back to <b>B</b> → visit <b>D</b>. The active path becomes <b>A → B → D</b>.
            <b> C</b> leaves the forward stack but is preserved as an archived branch you can restore. Merging and rebasing are not part of NavTrace.
          </p>
          <IconButton icon={X} size="sm" label="Hide explanation" onClick={() => setExplain(false)} />
        </div>
      )}

      <div className="ntw-branching-grid">
        <Panel title="Navigation tree" meta={`${tab} · ${graph.nodes.length} entries · ${branches.length} archived`} bodyClassName="ntw-branching-canvas"
          actions={
            <div className="ntw-legend">
              <span><i className="is-active" />Active path</span>
              <span><b />Current</span>
              <span><i className="is-forward" />Forward</span>
              <span><i className="is-archived" />Archived</span>
            </div>
          }>
          {graph.nodes.length ? (
            <NavGraph nodes={graph.nodes} edges={graph.edges} selectedId={sel?.id ?? null} fitKey={`${tab}-${graph.nodes.length}-${branches.length}`}
              ariaLabel={`Navigation tree for ${tab}`}
              onSelect={(id) => {
                const n = graph.nodes.find((x) => x.id === id);
                set({ selectedEntryId: id, selectedBranchId: n?.data.branchId ?? (id ? ui.selectedBranchId : null) });
              }} />
          ) : <EmptyState icon={GitBranch} title="No entries in this tab" />}
        </Panel>

        <div className="ntw-branching-side">
          <Panel title="Selected entry" icon={MousePointerClick}>
            {sel && selNode ? (
              <KV rows={[
                ['Entry', <span className="mono">{sel.id}</span>],
                ['Title', sel.title],
                ['URL', <span className="mono">{displayUrl(sel.url)}</span>],
                ['Status', <StatusBadge status={selNode.data.status} branchId={selNode.data.branchId} />],
                ['Tab', <span className="mono">{sel.tabId}</span>],
                ['Parent', <span className="mono">{sel.parentId ?? '— root'}</span>],
                ['Depth', <span className="mono">{depthOf(snapshot, sel.id)}</span>],
                ['Created at', <span className="mono">#{sel.createdAtSeq}</span>],
              ]} />
            ) : <p className="muted ntw-hint">Select a node to inspect it. Archived nodes select their whole branch.</p>}
          </Panel>

          <Panel title="Archived branches" meta={`${tab}`} icon={GitBranch} bodyClassName="ntw-branch-list">
            {branches.length === 0 ? (
              <p className="muted ntw-hint">No archived branches in this tab yet. Go Back, then visit a different page.</p>
            ) : branches.map((b) => {
              const on = ui.selectedBranchId === b.id;
              return (
                <div key={b.id} className={cx('ntw-branch', on && 'is-on')}>
                  <button type="button" className="ntw-branch-head" onClick={() => set({ selectedBranchId: on ? null : b.id, selectedEntryId: on ? null : b.entries[0] })} aria-pressed={on}>
                    <span className="mono ntw-branch-id">{b.id}</span>
                    <span className="ntw-branch-meta">forked at <span className="mono">{b.forkEntryId}</span> · {b.entries.length} {b.entries.length === 1 ? 'entry' : 'entries'} · archived #{b.archivedAtSeq}</span>
                  </button>
                  <div className="ntw-branch-chips">
                    <EntryChip id={b.forkEntryId} title={snapshot.entries[b.forkEntryId]?.title} tone="blue" />
                    {b.entries.map((id) => <EntryChip key={id} id={id} title={snapshot.entries[id]?.title} tone="ember" />)}
                  </div>
                  <Button size="sm" variant="ember" icon={RotateCcw} onClick={() => restore(b)}>
                    {b.tabId === snapshot.activeTabId ? 'Restore branch' : `Switch to ${b.tabId} & restore`}
                  </Button>
                </div>
              );
            })}
            <p className="ntw-branch-foot dim">Restoring makes the branch the active path. The path it replaces is archived in turn, so nothing is lost.</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status, branchId }: { status: string; branchId?: string }) {
  if (status === 'current') return <Badge tone="blue">Current</Badge>;
  if (status === 'back') return <Badge tone="blue">Back history</Badge>;
  if (status === 'forward') return <Badge tone="blue">Forward history</Badge>;
  if (status === 'archived') return <Badge tone="ember">Archived · {branchId}</Badge>;
  return <Badge>History</Badge>;
}
