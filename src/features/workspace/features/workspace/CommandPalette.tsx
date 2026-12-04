import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, CirclePlay, CornerDownLeft, Globe, PanelBottom, PanelLeft, Plus, Save, Search, X, type LucideIcon,
} from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { toNavigableUrl } from '../../engine-bridge/selectors';
import { Kbd, cx } from '../../components/ui';
import { ALL_NAV } from './nav';
import { useUI } from './uiStore';

interface Action { id: string; label: string; group: string; icon: LucideIcon; hint?: string; run: () => void }

export function CommandPalette({ onStartDemo, onSave }: { onStartDemo: () => void; onSave: () => void }) {
  const adapter = useAdapter();
  const { snapshot } = useWorkspace();
  const { ui, set, go } = useUI();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const close = () => { set({ paletteOpen: false }); setQ(''); setIdx(0); };

  const actions = useMemo<Action[]>(() => {
    const ex = (c: Parameters<typeof adapter.execute>[0]) => () => { adapter.execute(c); go('browser'); };
    const list: Action[] = [
      ...ALL_NAV.map((n) => ({ id: `go-${n.id}`, label: n.label, group: 'Go to', icon: n.icon, hint: n.hint, run: () => go(n.id) })),
      { id: 'demo', label: 'Run guided demo', group: 'Actions', icon: CirclePlay, run: onStartDemo },
      { id: 'open', label: 'Open new tab', group: 'Commands', icon: Plus, hint: 'OPEN_TAB', run: ex({ type: 'OPEN_TAB' }) },
      { id: 'close', label: `Close tab ${snapshot.activeTabId}`, group: 'Commands', icon: X, hint: 'CLOSE_TAB', run: ex({ type: 'CLOSE_TAB' }) },
      { id: 'back', label: 'Back', group: 'Commands', icon: ArrowLeft, hint: 'BACK', run: ex({ type: 'BACK' }) },
      { id: 'fwd', label: 'Forward', group: 'Commands', icon: ArrowRight, hint: 'FORWARD', run: ex({ type: 'FORWARD' }) },
      { id: 'next', label: 'Next tab', group: 'Commands', icon: ChevronRight, hint: 'NEXT_TAB', run: ex({ type: 'NEXT_TAB' }) },
      { id: 'prev', label: 'Previous tab', group: 'Commands', icon: ChevronLeft, hint: 'PREVIOUS_TAB', run: ex({ type: 'PREVIOUS_TAB' }) },
      { id: 'save', label: 'Save session', group: 'Actions', icon: Save, run: onSave },
      { id: 'console', label: 'Toggle event console', group: 'View', icon: PanelBottom, hint: '⌘J', run: () => set({ consoleOpen: !ui.consoleOpen }) },
      { id: 'sidebar', label: 'Toggle sidebar', group: 'View', icon: PanelLeft, hint: '⌘B', run: () => set({ sidebarCollapsed: !ui.sidebarCollapsed }) },
    ];
    return list;
  }, [adapter, go, set, onStartDemo, onSave, snapshot.activeTabId, ui.consoleOpen, ui.sidebarCollapsed]);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    const res = t ? actions.filter((a) => `${a.label} ${a.hint ?? ''} ${a.group}`.toLowerCase().includes(t)) : actions;
    const looksUrl = /^[\w-]+(\.[\w-]+)+/.test(q.trim()) || /^https?:\/\//.test(q.trim());
    return looksUrl
      ? [{ id: 'visit', label: `Visit ${q.trim()}`, group: 'Commands', icon: Globe, hint: 'VISIT', run: () => { adapter.execute({ type: 'VISIT', url: toNavigableUrl(q) }); go('browser'); } }, ...res]
      : res;
  }, [q, actions, adapter, go]);

  useEffect(() => { if (ui.paletteOpen) setTimeout(() => input.current?.focus(), 0); }, [ui.paletteOpen]);
  useEffect(() => setIdx(0), [q]);

  if (!ui.paletteOpen) return null;
  const run = (a: Action) => { close(); a.run(); };

  let lastGroup = '';
  return (
    <div className="ntw-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="ntw-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="ntw-palette-input">
          <Search size={15} strokeWidth={1.75} />
          <input ref={input} value={q} placeholder="Type a command, a screen, or a URL to visit…" aria-label="Search commands"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(filtered.length - 1, i + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              if (e.key === 'Enter' && filtered[idx]) run(filtered[idx]);
            }} />
          <Kbd>esc</Kbd>
        </div>
        <ul className="ntw-palette-list" role="listbox">
          {filtered.length === 0 && <li className="ntw-palette-empty">No matching commands</li>}
          {filtered.map((a, i) => {
            const Icon = a.icon;
            const header = a.group !== lastGroup ? a.group : null;
            lastGroup = a.group;
            return (
              <li key={a.id}>
                {header && <div className="ntw-palette-group">{header}</div>}
                <button type="button" role="option" aria-selected={i === idx} className={cx('ntw-palette-item', i === idx && 'is-on')}
                  onMouseEnter={() => setIdx(i)} onClick={() => run(a)}>
                  <Icon size={15} strokeWidth={1.75} />
                  <span>{a.label}</span>
                  {a.hint && <span className="mono dim ntw-palette-hint">{a.hint}</span>}
                  {i === idx && <CornerDownLeft size={13} className="dim" />}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
