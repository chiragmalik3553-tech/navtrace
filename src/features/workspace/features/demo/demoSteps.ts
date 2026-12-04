import type { WorkspaceAdapter } from '../../engine-bridge/WorkspaceAdapter';
import type { Command, CommandResult } from '../../engine-bridge/types';
import type { UIApi, ScreenId } from '../workspace/uiStore';
// Example URLs for the demo script: only inputs to real VISIT commands.
import { DEMO_PAGES } from '../../content/examples';

export interface DemoCtx {
  adapter: WorkspaceAdapter;
  ui: UIApi;
  /** Ids carried between steps (original + alternative session). */
  memo: Record<string, string>;
}

export interface DemoStep {
  title: string;
  body: string;
  screen: ScreenId;
  /** Executes real adapter calls — in production these are real engine commands, never canned results. */
  run: (ctx: DemoCtx) => Promise<void>;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs one real engine command; a step fails (with the engine's reason) unless the outcome is the expected one. */
function run(adapter: WorkspaceAdapter, command: Command, expect: 'APPLIED' | 'NO_OP' = 'APPLIED'): CommandResult {
  const r = adapter.execute(command);
  if (r.event.outcome !== expect) {
    throw new Error(`#${r.event.seq} ${command.type} was ${r.event.outcome}${r.event.reason ? ` (${r.event.reason})` : ''}, expected ${expect}`);
  }
  return r;
}

export const DEMO_STEPS: DemoStep[] = [
  {
    title: 'Open several tabs',
    body: 'Starts a fresh “guided-demo” session, opens two more tabs, then switches back to tab-1. Watch the circular tab list grow. Your previous session stays open in Saved Sessions.',
    screen: 'browser',
    run: async ({ adapter, ui, memo }) => {
      memo.orig = (await adapter.newSession('guided-demo')).id;
      const first = adapter.getState().snapshot.activeTabId;
      ui.go('browser');
      for (const c of [{ type: 'OPEN_TAB' }, { type: 'OPEN_TAB' }, { type: 'SWITCH_TAB', tabId: first }] as const) {
        await pause(350);
        run(adapter, c);
      }
    },
  },
  {
    title: 'Visit a sequence of pages',
    body: 'Three VISIT commands: A → B → C. Each push lands on the back stack.',
    screen: 'browser',
    run: async ({ adapter, ui }) => {
      ui.go('browser');
      for (const u of [DEMO_PAGES.a, DEMO_PAGES.b, DEMO_PAGES.c]) { await pause(380); run(adapter, { type: 'VISIT', url: u }); }
    },
  },
  {
    title: 'Navigate back',
    body: 'BACK pops B off the back stack. C moves to the forward stack.',
    screen: 'browser',
    run: async ({ adapter, ui }) => { ui.go('browser'); await pause(200); run(adapter, { type: 'BACK' }); },
  },
  {
    title: 'Visit a different page',
    body: 'VISIT D from B. A normal browser would discard C. NavTrace archives it as a branch instead.',
    screen: 'browser',
    run: async ({ adapter, ui }) => {
      ui.go('browser');
      await pause(200);
      const r = run(adapter, { type: 'VISIT', url: DEMO_PAGES.d });
      if (!r.event.archivedBranchId) throw new Error('The engine did not archive a forward branch');
    },
  },
  {
    title: 'See the archived branch',
    body: 'The active path is A → B → D. The dashed orange branch holds C, forked from B.',
    screen: 'branching',
    run: async ({ adapter, ui }) => {
      const b = adapter.getState().snapshot.archived.at(-1);
      if (!b) throw new Error('No archived branch yet: run the previous steps first');
      ui.go('branching', { selectedBranchId: b.id, selectedEntryId: b.entries[0] ?? null });
    },
  },
  {
    title: 'Restore the branch',
    body: 'RESTORE_BRANCH makes C active again. The displaced path (D) is archived in turn — nothing is lost.',
    screen: 'branching',
    run: async ({ adapter, ui }) => {
      const b = adapter.getState().snapshot.archived.at(-1);
      if (!b) throw new Error('No archived branch to restore');
      const r = run(adapter, { type: 'RESTORE_BRANCH', branchId: b.id });
      ui.go('branching', { selectedBranchId: r.event.archivedBranchId ?? null, selectedEntryId: r.snapshot.tabs[b.tabId]?.currentEntryId ?? null });
    },
  },
  {
    title: 'Inspect an earlier event',
    body: 'The Time Machine rebuilds the session at position #6 — right after visiting C. Read-only: the live session is untouched.',
    screen: 'replay',
    run: async ({ ui }) => { ui.go('replay', { replayPosition: 6 }); },
  },
  {
    title: 'Create a what-if session',
    body: 'Forks an independent alternative at #7 (after BACK), then visits a different page in it. The original is not modified.',
    screen: 'whatif',
    run: async ({ adapter, ui, memo }) => {
      const orig = memo.orig ?? adapter.getState().session.id;
      const alt = await adapter.fork(7, 'guided-what-if', orig);
      memo.alt = alt.id;
      await adapter.loadSession(alt.id);
      run(adapter, { type: 'VISIT', url: DEMO_PAGES.e });
      await adapter.loadSession(orig);
      ui.go('whatif');
    },
  },
  {
    title: 'Compare the two sessions',
    body: 'Shared trunk up to the fork, then two independent paths. Lineage is recorded, so the shared history is real ancestry.',
    screen: 'whatif',
    run: async ({ adapter, ui, memo }) => {
      if (!memo.orig || !memo.alt) throw new Error('Run the previous step first');
      const c = await adapter.compare(memo.orig, memo.alt);
      ui.go('whatif', { whatIf: { forkPosition: 7, comparison: c, busy: false } });
    },
  },
  {
    title: 'Corrupt a copy and recover',
    body: 'Breaks a next-pointer in the tab ring of an isolated copy. NavTrace detects it and rebuilds a verified state from the event log.',
    screen: 'recovery',
    run: async ({ adapter, ui }) => {
      ui.go('recovery', { recovery: { scenarioId: 'broken-links', running: true, run: null } });
      try {
        const result = await adapter.runScenario('broken-links');
        ui.set({ recovery: { scenarioId: 'broken-links', running: false, run: result } });
      } catch (e) {
        ui.set({ recovery: { scenarioId: 'broken-links', running: false, run: null } });
        throw e;
      }
    },
  },
  {
    title: 'Save the session',
    body: 'Saves to local IndexedDB storage. From Saved Sessions you can also export verified JSON.',
    screen: 'sessions',
    run: async ({ adapter, ui }) => {
      const r = await adapter.saveSession();
      ui.go('sessions');
      if (!r.ok) throw new Error(r.reason === 'CONFLICT' ? `revision conflict (stored rev ${r.storedRevision})` : r.detail);
      ui.toast(`Saved guided-demo · rev ${r.revision}`, 'success');
    },
  },
];
