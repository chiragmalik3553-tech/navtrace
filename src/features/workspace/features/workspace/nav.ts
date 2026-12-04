import {
  AppWindow, Cpu, FolderOpen, GitBranch, GitFork, History, LayoutDashboard, LifeBuoy, ScrollText, Settings2, type LucideIcon,
} from 'lucide-react';
import type { ScreenId } from './uiStore';

export interface NavItem { id: ScreenId; label: string; icon: LucideIcon; hint: string }

export const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: 'Workspace',
    items: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard, hint: 'Session summary' },
      { id: 'browser', label: 'Browser Simulator', icon: AppWindow, hint: 'Tabs, stacks and the tab ring' },
      { id: 'branching', label: 'Branching History', icon: GitBranch, hint: 'Archived forward paths' },
      { id: 'replay', label: 'Time Machine', icon: History, hint: 'Replay any event position' },
      { id: 'recovery', label: 'Recovery Lab', icon: LifeBuoy, hint: 'Corrupt a copy, watch it heal' },
      { id: 'whatif', label: 'What-if Navigation', icon: GitFork, hint: 'Fork and compare sessions' },
      { id: 'sessions', label: 'Saved Sessions', icon: FolderOpen, hint: 'Local sessions, import / export' },
    ],
  },
  {
    label: 'Developer tools',
    items: [
      { id: 'inspector', label: 'Engine Inspector', icon: Cpu, hint: 'Data structures and validation' },
      { id: 'events', label: 'Event Log', icon: ScrollText, hint: 'Immutable command stream' },
    ],
  },
  {
    label: 'System',
    items: [{ id: 'settings', label: 'Settings', icon: Settings2, hint: 'Interface preferences' }],
  },
];

export const ALL_NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
