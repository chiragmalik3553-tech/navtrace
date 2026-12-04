import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { RecoveryRun, SessionComparison } from '../../engine-bridge/types';

export type ScreenId =
  | 'overview' | 'browser' | 'branching' | 'replay' | 'recovery' | 'whatif' | 'sessions' | 'inspector' | 'events' | 'settings';

export interface Prefs {
  motion: 'system' | 'reduce' | 'full';
  edgeAnimation: boolean;
  consoleOpenByDefault: boolean;
}

export interface Toast { id: number; tone: 'success' | 'danger' | 'warning' | 'neutral' | 'violet'; text: string }

/** Workspace UI state. Purely presentational — engine state lives behind the adapter. */
export interface UIState {
  screen: ScreenId;
  sidebarCollapsed: boolean;
  consoleOpen: boolean;
  paletteOpen: boolean;
  demo: { active: boolean; step: number; ran: boolean[]; busy: boolean };
  selectedEntryId: string | null;
  selectedBranchId: string | null;
  replayPosition: number | null;
  whatIf: { forkPosition: number | null; comparison: SessionComparison | null; busy: boolean };
  recovery: { scenarioId: string | null; run: RecoveryRun | null; running: boolean };
  hoveredTabId: string | null;
  prefs: Prefs;
  toast: Toast | null;
}

const initial: UIState = {
  screen: 'overview',
  sidebarCollapsed: false,
  consoleOpen: false,
  paletteOpen: false,
  demo: { active: false, step: 0, ran: [], busy: false },
  selectedEntryId: null,
  selectedBranchId: null,
  replayPosition: null,
  whatIf: { forkPosition: null, comparison: null, busy: false },
  recovery: { scenarioId: null, run: null, running: false },
  hoveredTabId: null,
  prefs: { motion: 'system', edgeAnimation: true, consoleOpenByDefault: false },
  toast: null,
};

export interface UIApi {
  ui: UIState;
  set: (patch: Partial<UIState> | ((s: UIState) => Partial<UIState>)) => void;
  go: (screen: ScreenId, patch?: Partial<UIState>) => void;
  toast: (text: string, tone?: Toast['tone']) => void;
}

const UICtx = createContext<UIApi | null>(null);
let toastSeq = 1;

export function UIProvider({ children, initialScreen }: { children: ReactNode; initialScreen?: ScreenId }) {
  const [ui, setUI] = useState<UIState>({ ...initial, screen: initialScreen ?? initial.screen });
  const set = useCallback<UIApi['set']>((patch) => {
    setUI((s) => ({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) }));
  }, []);
  const go = useCallback<UIApi['go']>((screen, patch) => {
    setUI((s) => ({ ...s, ...patch, screen, replayPosition: screen === 'replay' ? patch?.replayPosition ?? s.replayPosition : null }));
  }, []);
  const toast = useCallback<UIApi['toast']>((text, tone = 'neutral') => {
    const id = toastSeq++;
    setUI((s) => ({ ...s, toast: { id, text, tone } }));
    setTimeout(() => setUI((s) => (s.toast?.id === id ? { ...s, toast: null } : s)), 2800);
  }, []);
  const api = useMemo(() => ({ ui, set, go, toast }), [ui, set, go, toast]);
  return <UICtx.Provider value={api}>{children}</UICtx.Provider>;
}

export function useUI(): UIApi {
  const c = useContext(UICtx);
  if (!c) throw new Error('useUI must be used inside <UIProvider>');
  return c;
}
