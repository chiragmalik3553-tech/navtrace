import '../../styles/tokens.css';
import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import type { WorkspaceAdapter } from '../../engine-bridge/WorkspaceAdapter';
import { WorkspaceProvider, useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { cx } from '../../components/ui';
import { UIProvider, useUI, type ScreenId } from './uiStore';
import { TopBar, type Mode } from './TopBar';
import { Sidebar } from './Sidebar';
import { ConsolePanel } from './ConsolePanel';
import { CommandPalette } from './CommandPalette';
import { OverviewScreen } from '../overview/OverviewScreen';
import { BrowserSimulator } from '../browser/BrowserSimulator';
import { BranchingScreen } from '../branching/BranchingScreen';
import { TimeMachineScreen } from '../replay/TimeMachineScreen';
import { RecoveryLab } from '../recovery/RecoveryLab';
import { WhatIfScreen } from '../what-if/WhatIfScreen';
import { SessionsScreen } from '../sessions/SessionsScreen';
import { EngineInspector } from '../inspector/EngineInspector';
import { EventLogScreen } from '../events/EventLogScreen';
import { SettingsScreen } from '../settings/SettingsScreen';
import { GuidedDemo } from '../demo/GuidedDemo';
import './workspace.css';

const SCREENS: Record<ScreenId, ComponentType> = {
  overview: OverviewScreen,
  browser: BrowserSimulator,
  branching: BranchingScreen,
  replay: TimeMachineScreen,
  recovery: RecoveryLab,
  whatif: WhatIfScreen,
  sessions: SessionsScreen,
  inspector: EngineInspector,
  events: EventLogScreen,
  settings: SettingsScreen,
};

export interface WorkspaceAppProps {
  adapter: WorkspaceAdapter;
  /** Called by the "Back to landing page" control. */
  onExitToLanding?: () => void;
  initialScreen?: ScreenId;
}

export function WorkspaceApp({ adapter, onExitToLanding, initialScreen }: WorkspaceAppProps) {
  return (
    <WorkspaceProvider adapter={adapter}>
      <UIProvider initialScreen={initialScreen}>
        <Shell onExit={onExitToLanding ?? (() => { window.location.href = '/'; })} />
      </UIProvider>
    </WorkspaceProvider>
  );
}

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

function Shell({ onExit }: { onExit: () => void }) {
  const adapter = useAdapter();
  const { session } = useWorkspace();
  const { ui, set, go, toast } = useUI();
  const [saving, setSaving] = useState(false);
  const mode: Mode = ui.screen === 'replay' ? 'Replay' : session.kind === 'alternative' ? 'What-if' : 'Live';

  const save = useCallback(async () => {
    setSaving(true);
    const r = await adapter.saveSession().catch((e: unknown) => ({ ok: false as const, reason: 'ERROR' as const, detail: e instanceof Error ? e.message : String(e) }));
    setSaving(false);
    if (r.ok) toast(`Saved ${adapter.getState().session.name} · rev ${r.revision}`, 'success');
    else if (r.reason === 'CONFLICT') { toast('Revision conflict — nothing was overwritten', 'warning'); go('sessions'); }
    else if (r.reason === 'STORAGE_UNAVAILABLE') toast('Local storage unavailable — export as JSON instead', 'danger');
    else toast(`Not saved: ${r.detail}`, 'danger');
  }, [adapter, toast, go]);

  const startDemo = useCallback(() => set({ demo: { active: true, step: 0, ran: [], busy: false } }), [set]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'k') { e.preventDefault(); set((s) => ({ paletteOpen: !s.paletteOpen })); }
      else if (mod && k === 'j') { e.preventDefault(); set((s) => ({ consoleOpen: !s.consoleOpen })); }
      else if (mod && k === 'b') { e.preventDefault(); set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })); }
      else if (mod && k === 's') { e.preventDefault(); void save(); }
      else if (e.altKey && !isTyping(e.target) && ui.screen === 'browser' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        adapter.execute({ type: e.key === 'ArrowLeft' ? 'BACK' : 'FORWARD' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [set, save, adapter, ui.screen]);

  const Screen = SCREENS[ui.screen];
  const ToastIcon = ui.toast?.tone === 'success' ? CircleCheck : ui.toast?.tone === 'danger' || ui.toast?.tone === 'warning' ? CircleAlert : Info;

  return (
    <div className="ntw" data-motion={ui.prefs.motion}>
      <TopBar mode={mode} onExit={onExit} saving={saving} />
      <div className={cx('ntw-body', ui.sidebarCollapsed && 'is-collapsed')}>
        <Sidebar onStartDemo={startDemo} />
        <main className={cx('ntw-main', mode === 'Replay' && 'is-replay', mode === 'What-if' && 'is-whatif')}>
          <div className="ntw-screen" key={ui.screen}>
            <Screen />
          </div>
          {ui.screen !== 'events' && <ConsolePanel />}
        </main>
      </div>
      <CommandPalette onStartDemo={startDemo} onSave={() => void save()} />
      {ui.demo.active && <GuidedDemo />}
      {ui.toast && (
        <div className={cx('ntw-toast', `is-${ui.toast.tone}`)} role="status" key={ui.toast.id}>
          <ToastIcon size={14} strokeWidth={2} />
          <span>{ui.toast.text}</span>
        </div>
      )}
    </div>
  );
}
