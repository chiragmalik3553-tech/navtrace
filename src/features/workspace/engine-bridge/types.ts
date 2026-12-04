/**
 * UI view-model types.
 *
 * These describe what the workspace RENDERS — they are not the engine's internal types.
 * During integration, map the real engine's state/results onto these shapes inside an
 * adapter (see WorkspaceAdapter.ts). Nothing in src/features imports engine code directly.
 */

export type TabId = string;
export type EntryId = string;
export type BranchId = string;
export type SessionId = string;

export type CommandName =
  | 'VISIT'
  | 'BACK'
  | 'FORWARD'
  | 'OPEN_TAB'
  | 'CLOSE_TAB'
  | 'SWITCH_TAB'
  | 'NEXT_TAB'
  | 'PREVIOUS_TAB'
  | 'RESTORE_BRANCH';

export const COMMAND_NAMES: CommandName[] = [
  'VISIT', 'BACK', 'FORWARD', 'OPEN_TAB', 'CLOSE_TAB', 'SWITCH_TAB', 'NEXT_TAB', 'PREVIOUS_TAB', 'RESTORE_BRANCH',
];

export type Command =
  | { type: 'VISIT'; url: string }
  | { type: 'BACK' }
  | { type: 'FORWARD' }
  | { type: 'OPEN_TAB' }
  | { type: 'CLOSE_TAB'; tabId?: TabId }
  | { type: 'SWITCH_TAB'; tabId: TabId }
  | { type: 'NEXT_TAB' }
  | { type: 'PREVIOUS_TAB' }
  | { type: 'RESTORE_BRANCH'; branchId: BranchId };

/** APPLIED = state changed · NO_OP = valid, nothing to change · REJECTED = refused, state untouched. */
export type Outcome = 'APPLIED' | 'NO_OP' | 'REJECTED';
export type CheckResult = 'PASS' | 'FAIL' | 'SKIPPED';

export interface EntryView {
  id: EntryId;
  url: string;
  title: string;
  parentId: EntryId | null;
  tabId: TabId;
  /** Event sequence position that created this entry (0 = initial state). */
  createdAtSeq: number;
}

export interface TabView {
  id: TabId;
  currentEntryId: EntryId;
  /** Back stack, bottom → top. Top (last element) is the page Back returns to. */
  back: EntryId[];
  /** Forward stack, bottom → top. Top (last element) is the page Forward goes to. */
  forward: EntryId[];
}

export interface ArchivedBranchView {
  id: BranchId;
  tabId: TabId;
  /** Entry the abandoned path forked from. */
  forkEntryId: EntryId;
  /** Archived entries in path order, starting right after the fork point. */
  entries: EntryId[];
  archivedAtSeq: number;
}

export interface SessionSnapshot {
  /** Event position this snapshot represents (0 = initial state). */
  position: number;
  tabs: Record<TabId, TabView>;
  /** Circular doubly linked tab list, in `next` order. ring[i].next = ring[(i+1) % n]. */
  ring: TabId[];
  activeTabId: TabId;
  entries: Record<EntryId, EntryView>;
  archived: ArchivedBranchView[];
  digest: string;
  /**
   * Per-tab navigation graph from the engine's graph query API
   * (getNavigationGraph). Present for engine states; absent for the Recovery
   * Lab's deliberately damaged copies, which the query API cannot read.
   */
  graphs?: Record<TabId, TabGraphView>;
  /** Hash-map occupancy of the engine's entry and tab indexes (absent for damaged copies). */
  indexes?: { entries: HashMapStats; tabs: HashMapStats };
}

export interface HashMapStats {
  size: number;
  buckets: number;
  /** Largest bucket (collision chain) length. */
  longestChain: number;
}

export interface TabGraphNodeView {
  id: EntryId;
  status: 'back' | 'current' | 'forward' | 'archived';
  branchId: BranchId | null;
  depth: number;
}

export interface TabGraphView {
  tabId: TabId;
  rootId: EntryId;
  currentId: EntryId;
  /** In creation order. */
  nodes: TabGraphNodeView[];
  edges: Array<{ from: EntryId; to: EntryId }>;
}

export interface EventView {
  seq: number;
  command: Command;
  tabId: TabId | null;
  outcome: Outcome;
  structural: CheckResult;
  transition: CheckResult;
  reason?: string;
  digestBefore: string;
  digestAfter: string;
  archivedBranchId?: BranchId;
  restoredBranchId?: BranchId;
}

export type SessionKind = 'original' | 'alternative';
export type SessionHealth = 'HEALTHY' | 'DAMAGED' | 'RECOVERY_AVAILABLE';

export interface SessionMeta {
  id: SessionId;
  name: string;
  kind: SessionKind;
  parentId?: SessionId;
  parentName?: string;
  forkedAtSeq?: number;
  /** Persisted revision number; increments on every successful save. */
  revision: number;
  /** True when there are events not yet saved. */
  dirty: boolean;
  /** Has never been saved. */
  unsaved: boolean;
  eventCount: number;
  health: SessionHealth;
}

export type Consistency =
  | { kind: 'CONSISTENT' }
  | { kind: 'REJECTED'; seq: number; reason: string }
  | { kind: 'CORRUPTED'; detail: string }
  | { kind: 'RECOVERY_AVAILABLE'; detail: string };

export interface CommandResult {
  event: EventView;
  snapshot: SessionSnapshot;
}

export interface ValidationCheck {
  id: string;
  label: string;
  result: CheckResult;
  detail?: string;
}

export interface WorkspaceState {
  session: SessionMeta;
  snapshot: SessionSnapshot;
  events: EventView[];
  consistency: Consistency;
  lastResult: CommandResult | null;
}

export type SaveResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'CONFLICT'; storedRevision: number; localRevision: number }
  | { ok: false; reason: 'STORAGE_UNAVAILABLE'; detail: string }
  /** Any other storage refusal (e.g. the stored record is damaged or no longer continues this session). */
  | { ok: false; reason: 'ERROR'; detail: string };

/* ---------- Recovery ---------- */

export type RecoveryStatus = 'HEALTHY' | 'FULLY_RECOVERED' | 'PARTIAL_RECOVERY_AVAILABLE' | 'UNRECOVERABLE';

export interface CorruptionScenario {
  id: string;
  name: string;
  description: string;
  target: 'tabs' | 'history' | 'branches' | 'snapshot' | 'log' | 'none';
}

/** Elements to highlight as damaged in the before/after visualisation. */
export interface CorruptionMarks {
  tabs?: TabId[];
  links?: Array<[TabId, TabId]>;
  entries?: EntryId[];
  branches?: BranchId[];
  events?: number[];
  activeMissing?: boolean;
}

export interface RecoveryRun {
  runId: string;
  scenarioId: string;
  status: RecoveryStatus;
  inconsistency: string | null;
  firstFailingSeq: number | null;
  lastVerifiedSeq: number;
  totalEvents: number;
  proposal: string;
  /** Number of recorded events that would NOT be carried forward. */
  potentialLossEvents: number;
  damaged: SessionSnapshot;
  marks: CorruptionMarks;
  recovered: SessionSnapshot | null;
  checks: ValidationCheck[];
  /** Partial recovery only: has the user approved continuing from the verified prefix? */
  approved: boolean;
}

/* ---------- What-if comparison ---------- */

export interface SessionComparison {
  a: SessionMeta;
  b: SessionMeta;
  /** DERIVED = b was forked from a (or vice versa) — shared history is real ancestry.
   *  INDEPENDENT = no recorded lineage; matching entries are only equivalent content. */
  lineage: 'DERIVED' | 'INDEPENDENT';
  divergenceSeq: number | null;
  divergenceEntryId: EntryId | null;
  tabId: TabId;
  sharedPath: EntryId[];
  pathA: EntryId[];
  pathB: EntryId[];
  onlyA: EntryId[];
  onlyB: EntryId[];
  archivedOnlyA: BranchId[];
  archivedOnlyB: BranchId[];
  tabsOnlyA: TabId[];
  tabsOnlyB: TabId[];
  snapshotA: SessionSnapshot;
  snapshotB: SessionSnapshot;
  /** The engine's own verdict (compareSessions → relationship). */
  relationship?: { kind: 'SHARED_HISTORY' | 'EQUIVALENT_CONTENT' | 'UNRELATED'; ancestry: string; explanation: string };
}
