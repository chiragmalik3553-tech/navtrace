import { useEffect, useState, type FormEvent } from 'react';
import { AppWindow, ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, CornerDownLeft, Globe, Plus, X } from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { activeTab, depthOf, displayUrl, isNewTab, toNavigableUrl } from '../../engine-bridge/selectors';
import type { Command } from '../../engine-bridge/types';
import { Badge, IconButton, ScreenHeader, cx } from '../../components/ui';
import { useUI } from '../workspace/uiStore';
import { PageViewport, Favicon } from './PageViewport';
import { StackLanes } from './StackLanes';
import { TabRing } from './TabRing';
import { CommandResultCard } from './CommandResultCard';
import './browser.css';

export function BrowserSimulator() {
  const adapter = useAdapter();
  const { snapshot, lastResult } = useWorkspace();
  const { ui, set } = useUI();
  const tab = activeTab(snapshot);
  const cur = snapshot.entries[tab.currentEntryId];
  const [addr, setAddr] = useState('');
  useEffect(() => setAddr(cur && !isNewTab(cur.url) ? displayUrl(cur.url) : ''), [cur?.id, cur?.url]);

  const ex = (c: Command) => adapter.execute(c);
  const submit = (e: FormEvent) => { e.preventDefault(); if (addr.trim()) ex({ type: 'VISIT', url: toNavigableUrl(addr) }); };
  const lastType = lastResult?.event.command.type;
  const dir = lastType === 'BACK' ? 'back' : lastType === 'FORWARD' ? 'forward' : lastType === 'VISIT' ? 'visit' : 'none';

  return (
    <div className="ntw-sim">
      <ScreenHeader icon={AppWindow} title="Browser Simulator"
        description="Drive the modeled browser. Every click is a recorded engine command, validated before the state changes."
        actions={<Badge tone="neutral" title="NavTrace models navigation state; it does not load websites.">Modeled browser · no live pages</Badge>} />

      <div className="ntw-sim-grid">
        <div className="ntw-sim-main">
          <div className="ntw-browser">
            <div className="ntw-tabstrip" role="tablist" aria-label="Open tabs (circular order)">
              <div className="ntw-tabstrip-cycle">
                <IconButton size="sm" icon={ChevronLeft} label="Previous tab" tip="Previous tab · PREVIOUS_TAB" onClick={() => ex({ type: 'PREVIOUS_TAB' })} />
                <IconButton size="sm" icon={ChevronRight} label="Next tab" tip="Next tab · NEXT_TAB" onClick={() => ex({ type: 'NEXT_TAB' })} />
              </div>
              {snapshot.ring.map((tid) => {
                const t = snapshot.tabs[tid];
                const e = t && snapshot.entries[t.currentEntryId];
                const on = tid === snapshot.activeTabId;
                return (
                  <div key={tid} className={cx('ntw-tab', on && 'is-on', ui.hoveredTabId === tid && 'is-hover')}
                    onMouseEnter={() => set({ hoveredTabId: tid })} onMouseLeave={() => set({ hoveredTabId: null })}>
                    <button type="button" role="tab" aria-selected={on} className="ntw-tab-main" onClick={() => ex({ type: 'SWITCH_TAB', tabId: tid })}
                      title={`${tid} · ${e?.title ?? ''}`}>
                      <Favicon url={e?.url ?? ''} size={16} />
                      <span className="ntw-tab-title">{e?.title ?? 'Unknown'}</span>
                      <span className="ntw-tab-id mono">{tid}</span>
                    </button>
                    <button type="button" className="ntw-tab-close" aria-label={`Close ${tid}`} onClick={() => ex({ type: 'CLOSE_TAB', tabId: tid })}>
                      <X size={12} strokeWidth={2} />
                    </button>
                  </div>
                );
              })}
              <IconButton size="sm" icon={Plus} label="Open new tab" tip="New tab · OPEN_TAB" onClick={() => ex({ type: 'OPEN_TAB' })} />
            </div>

            <div className="ntw-toolbar">
              <IconButton icon={ArrowLeft} label="Back" tip={tab.back.length ? `Back · BACK (${tab.back.length})  ⌥←` : 'Back stack empty'}
                disabled={!tab.back.length} onClick={() => ex({ type: 'BACK' })} />
              <IconButton icon={ArrowRight} label="Forward" tip={tab.forward.length ? `Forward · FORWARD (${tab.forward.length})  ⌥→` : 'Forward stack empty'}
                disabled={!tab.forward.length} onClick={() => ex({ type: 'FORWARD' })} />
              <form className="ntw-address" onSubmit={submit}>
                <Globe size={14} strokeWidth={1.75} />
                <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Type a URL to VISIT, e.g. en.wikipedia.org/wiki/Stack"
                  aria-label="Address" spellCheck={false} autoComplete="off" className="mono" />
                <span className="ntw-address-meta mono">{tab.id} · {cur?.id}</span>
                <button type="submit" className="ntw-go" disabled={!addr.trim()}>
                  <span>Go</span><CornerDownLeft size={12} />
                </button>
              </form>
              <span className="ntw-depth mono" title="Depth of the current entry in this tab's navigation tree">depth {cur ? depthOf(snapshot, cur.id) : 0}</span>
            </div>

            {cur && (
              <PageViewport snapshot={snapshot} entry={cur} tab={tab} dir={dir} onVisit={(url) => ex({ type: 'VISIT', url })} />
            )}
          </div>

          <StackLanes snapshot={snapshot} lastResult={lastResult} onBack={() => ex({ type: 'BACK' })} onForward={() => ex({ type: 'FORWARD' })} />
        </div>

        <aside className="ntw-sim-side">
          <TabRing snapshot={snapshot} hoveredTabId={ui.hoveredTabId} onHover={(t) => set({ hoveredTabId: t })}
            onSwitch={(tabId) => ex({ type: 'SWITCH_TAB', tabId })} lastCommand={lastType} />
          <CommandResultCard result={lastResult} />
        </aside>
      </div>
    </div>
  );
}

