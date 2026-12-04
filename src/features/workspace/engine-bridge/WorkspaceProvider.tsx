import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { WorkspaceAdapter } from './WorkspaceAdapter';
import type { WorkspaceState } from './types';

const AdapterContext = createContext<WorkspaceAdapter | null>(null);

export function WorkspaceProvider({ adapter, children }: { adapter: WorkspaceAdapter; children: ReactNode }) {
  return <AdapterContext.Provider value={adapter}>{children}</AdapterContext.Provider>;
}

export function useAdapter(): WorkspaceAdapter {
  const adapter = useContext(AdapterContext);
  if (!adapter) throw new Error('useAdapter must be used inside <WorkspaceProvider>');
  return adapter;
}

/** Live session state. Re-renders only when the adapter reports a change. */
export function useWorkspace(): WorkspaceState {
  const adapter = useAdapter();
  return useSyncExternalStore(adapter.subscribe, adapter.getState);
}
