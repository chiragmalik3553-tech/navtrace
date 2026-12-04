import { useMemo, useState } from 'react';
import { Binary, Braces, Copy, Cpu, GitBranch, Hash, Layers, ListOrdered, RefreshCcw, ShieldCheck, Timer } from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { EntryView, TabView } from '../../engine-bridge/types';
import { activeTab, ancestry, depthOf, displayUrl } from '../../engine-bridge/selectors';
import { Button, CheckMark, EntryChip, IconButton, KV, Panel, ScreenHeader, TextInput, cx } from '../../components/ui';
import { useUI } from '../workspace/uiStore';
import './inspector.css';

const COMPLEXITY: Array<[string, string, string]> = [
  ['Stack push / pop', 'O(1) amortized', 'Back and Forward stacks per tab'],
  ['Hash map lookup', 'O(1) average', 'Entry and tab indexes'],
  ['Circular tab traversal', 'O(1)', 'next / prev pointers'],
  ['Complete validated command', 'O(S log S)', 'S = state size; includes structural + transition checks'],
  ['Full replay', 'O(N² log N) worst case', 'N = events; checkpoints shorten typical replays'],
];

export function EngineInspector() {
  const adapter = useAdapter();
  const { snapshot, events, session, lastResult } = useWorkspace();
  const { toast } = useUI();
  const [lookup, setLookup] = useState('');
  const [rawOpen, setRawOpen] = useState(false);
  const checks = useMemo(() => adapter.validate(), [adapter, snapshot]);
  const tab = activeTab(snapshot);
  const n = snapshot.ring.length;
  const entryCount = Object.keys(snapshot.entries).length;
  const hit: EntryView | TabView | undefined = lookup.trim() ? (snapshot.entries[lookup.trim()] as EntryView | undefined) ?? snapshot.tabs[lookup.trim()] : undefined;
  const chain = tab ? ancestry(snapshot, tab.currentEntryId) : [];
  const last = events[events.length - 1];

  return (
    <div className="ntw-inspector">
      <ScreenHeader icon={Cpu} title="Engine Inspector"
        description="The data structures behind the session, shown live. Technical values are read straight from the current snapshot." />

      <div className="ntw-insp-grid">
        <Panel icon={Layers} title="Back / Forward stacks" meta={`${tab?.id} · O(1) amortized`}>
          {tab && (
            <div className="ntw-insp-stacks">
              <div>
                <span className="ntw-insp-label">Back · {tab.back.length}</span>
                {[...tab.back].reverse().map((id, i) => <EntryChip key={id} id={id} title={snapshot.entries[id]?.title} tone="blue" top={i === 0} />)}
                {!tab.back.length && <span className="dim mono">∅</span>}
              </div>
              <div>
                <span className="ntw-insp-label">Forward · {tab.forward.length}</span>
                {[...tab.forward].reverse().map((id, i) => <EntryChip key={id} id={id} title={snapshot.entries[id]?.title} tone="blue" top={i === 0} />)}
                {!tab.forward.length && <span className="dim mono">∅</span>}
              </div>
            </div>
          )}
        </Panel>

        <Panel icon={RefreshCcw} title="Circular doubly linked tab list" meta="traversal O(1)">
          <table className="ntw-insp-table">
            <thead><tr><th>prev</th><th>node</th><th>next</th><th>current entry</th></tr></thead>
            <tbody>
              {snapshot.ring.map((t, i) => (
                <tr key={t} className={cx(t === snapshot.activeTabId && 'is-on')}>
                  <td className="mono dim">{snapshot.ring[(i - 1 + n) % n]}</td>
                  <td className="mono">{t}{t === snapshot.activeTabId && <span className="ntw-insp-active">active</span>}</td>
                  <td className="mono dim">{snapshot.ring[(i + 1) % n]}</td>
                  <td className="mono dim">{snapshot.tabs[t]?.currentEntryId}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ntw-insp-note dim">Last node’s next is the first node — the list wraps both ways.</p>
        </Panel>

        <Panel icon={Hash} title="Hash map lookup" meta="O(1) average">
          <KV rows={[
            ['entryIndex', <span className="mono">{entryCount} keys{snapshot.indexes ? ` · ${snapshot.indexes.entries.buckets} buckets · longest chain ${snapshot.indexes.entries.longestChain}` : ''}</span>],
            ['tabIndex', <span className="mono">{Object.keys(snapshot.tabs).length} keys{snapshot.indexes ? ` · ${snapshot.indexes.tabs.buckets} buckets · longest chain ${snapshot.indexes.tabs.longestChain}` : ''}</span>],
            ['archive', <span className="mono">{snapshot.archived.length} branches · linear list</span>],
          ]} />
          <TextInput icon={Binary} placeholder="Look up an id, e.g. entry-5 or tab-2" value={lookup} onChange={(e) => setLookup(e.target.value)} className="ntw-insp-lookup mono" aria-label="Lookup id" />
          {lookup.trim() && (
            <div className={cx('ntw-insp-hit', !hit && 'is-miss')}>
              {!hit ? <span className="mono">miss · “{lookup.trim()}” not in any index</span>
                : 'url' in hit ? <span className="mono">hit · {hit.id} → {displayUrl(hit.url)} (tab {hit.tabId}, parent {hit.parentId ?? '∅'})</span>
                  : <span className="mono">hit · {hit.id} → current {hit.currentEntryId}, back {hit.back.length}, fwd {hit.forward.length}</span>}
            </div>
          )}
        </Panel>

        <Panel icon={GitBranch} title="Navigation ancestry" meta={`depth ${tab ? depthOf(snapshot, tab.currentEntryId) : 0}`}>
          <div className="ntw-insp-chain">
            {chain.map((id, i) => (
              <span key={id} className="ntw-insp-chain-item">
                <EntryChip id={id} title={snapshot.entries[id]?.title} tone={i === chain.length - 1 ? 'blue' : 'neutral'} />
                {i < chain.length - 1 && <span className="dim">→</span>}
              </span>
            ))}
          </div>
          <p className="ntw-insp-note dim">Every entry stores its parent, forming a tree per tab. Archived branches hang off their fork entry.</p>
        </Panel>

        <Panel icon={ListOrdered} title="State counters">
          <div className="ntw-insp-counters">
            {[
              ['Tabs', n], ['Entries', entryCount], ['Archived', snapshot.archived.length], ['Events', events.length],
              ['Next seq', events.length + 1], ['Revision', session.unsaved ? '—' : session.revision],
            ].map(([k, v]) => (
              <div key={String(k)}><span>{k}</span><b className="mono tnum">{v}</b></div>
            ))}
          </div>
        </Panel>

        <Panel icon={Timer} title="Event sequence & digest">
          <KV rows={[
            ['Last event', last ? <span className="mono">#{last.seq} {last.command.type}</span> : <span className="dim">none</span>],
            ['State digest', <span className="ntw-insp-digest"><span className="mono">{snapshot.digest}</span>
              <IconButton size="sm" icon={Copy} label="Copy digest" onClick={() => { void navigator.clipboard?.writeText(snapshot.digest); toast('Digest copied', 'neutral'); }} /></span>],
            ['Matches last event', last ? <CheckMark result={last.digestAfter === snapshot.digest ? 'PASS' : 'FAIL'} /> : <span className="dim">—</span>],
          ]} />
        </Panel>

        <Panel icon={ShieldCheck} title="Structural validation" meta="current state">
          <ul className="ntw-insp-checks">
            {checks.map((c) => (
              <li key={c.id}><CheckMark result={c.result} /><span>{c.label}</span><span className="mono dim">{c.detail}</span></li>
            ))}
          </ul>
        </Panel>

        <Panel icon={ShieldCheck} title="Transition validation" meta={lastResult ? `#${lastResult.event.seq}` : last ? `#${last.seq}` : ''}>
          {last ? (
            <KV rows={[
              ['Command', <span className="mono">{last.command.type}</span>],
              ['Result', <CheckMark result={(lastResult?.event ?? last).transition} />],
              ['Meaning', (lastResult?.event ?? last).transition === 'SKIPPED' ? 'Command was rejected before mutation, so there was no transition to check.' : 'Before → after state satisfies the command’s rules.'],
            ]} />
          ) : <p className="muted">No commands yet.</p>}
        </Panel>

        <Panel icon={Timer} title="Complexity" className="ntw-insp-wide">
          <table className="ntw-insp-table is-complexity">
            <tbody>
              {COMPLEXITY.map(([op, o, note]) => (
                <tr key={op}><td>{op}</td><td className="mono ntw-insp-o">{o}</td><td className="dim">{note}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="ntw-insp-note dim">A single validated command is not constant-time: it re-checks structure after applying the change.</p>
        </Panel>

        <Panel icon={Braces} title="Raw state" meta="read-only JSON" className="ntw-insp-full"
          actions={<Button size="sm" variant="ghost" onClick={() => setRawOpen(!rawOpen)}>{rawOpen ? 'Collapse' : 'Expand'}</Button>}>
          {rawOpen ? <pre className="ntw-insp-raw mono">{JSON.stringify(snapshot, null, 2)}</pre>
            : <p className="muted" style={{ fontSize: 12.5 }}>{entryCount} entries, {n} tabs, {snapshot.archived.length} branches. Expand to view the full snapshot.</p>}
        </Panel>
      </div>
    </div>
  );
}
