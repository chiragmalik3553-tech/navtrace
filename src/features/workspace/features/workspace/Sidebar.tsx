import { CirclePlay, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { cx } from '../../components/ui';
import { NAV_GROUPS } from './nav';
import { useUI } from './uiStore';

export function Sidebar({ onStartDemo }: { onStartDemo: () => void }) {
  const { ui, go, set } = useUI();
  const collapsed = ui.sidebarCollapsed;
  return (
    <nav className={cx('ntw-sidebar', collapsed && 'is-collapsed')} aria-label="Workspace">
      <div className="ntw-sidebar-scroll">
        {NAV_GROUPS.map((g) => (
          <div key={g.label} className="ntw-navgroup">
            <div className="ntw-navgroup-label">{collapsed ? <span aria-hidden="true">·</span> : g.label}</div>
            <ul>
              {g.items.map((it) => {
                const Icon = it.icon;
                const on = ui.screen === it.id;
                return (
                  <li key={it.id}>
                    <button type="button" className={cx('ntw-navitem', on && 'is-on')} aria-current={on ? 'page' : undefined}
                      onClick={() => go(it.id)} data-tip={collapsed ? it.label : undefined} data-tip-side="right" title={collapsed ? undefined : it.hint}>
                      <Icon size={16} strokeWidth={1.75} />
                      <span className="ntw-navitem-label">{it.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="ntw-sidebar-foot">
        <button type="button" className={cx('ntw-demo-btn', ui.demo.active && 'is-on')} onClick={onStartDemo}
          data-tip={collapsed ? 'Guided demo' : undefined} data-tip-side="right">
          <CirclePlay size={16} strokeWidth={1.75} />
          <span className="ntw-navitem-label">{ui.demo.active ? 'Demo running' : 'Guided demo'}</span>
        </button>
        <button type="button" className="ntw-navitem ntw-collapse" onClick={() => set({ sidebarCollapsed: !collapsed })}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} data-tip={collapsed ? 'Expand  ⌘B' : undefined} data-tip-side="right">
          {collapsed ? <PanelLeftOpen size={16} strokeWidth={1.75} /> : <PanelLeftClose size={16} strokeWidth={1.75} />}
          <span className="ntw-navitem-label">Collapse</span>
        </button>
      </div>
    </nav>
  );
}
