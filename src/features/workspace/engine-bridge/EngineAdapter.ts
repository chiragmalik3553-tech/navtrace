/**
 * The production WorkspaceAdapter: connects the approved dashboard to the
 * real NavTrace engine (src/engine) and IndexedDB storage (src/storage).
 *
 * Ownership:
 * - Every open session owns exactly ONE authoritative NavigationEngine (for
 *   an alternative: the AlternativeSession's own engine). Commands go only
 *   through engine.dispatch; the adapter never edits engine state.
 * - The UI reads immutable view models (types.ts) derived from engine state.
 *   They are rebuilt only when the engine's state or log changes and are
 *   cached by state identity, so React renders never replay anything.
 * - Historical inspection (Time Machine), forks, comparisons and recovery
 *   scenarios use the engine's replay / what-if / recovery APIs on the live
 *   engine's verified timeline or on independent JSON copies. None of them
 *   mutates the live engine.
 */
import { NavigationEngine } from '../../../engine/engine';
import { engineStateDigest } from '../../../engine/engine';
import { stateDigest } from '../../../engine/digest';
import { hashMapGet, hashMapValues, type HashMap } from '../../../engine/hashMap';
import { getNavigationGraph } from '../../../engine/queries';
import { acceptPartialRecovery, diagnoseSession, resumeRecovered } from '../../../engine/recovery';
import { captureSession, engineTimeline } from '../../../engine/replay';
import { validateState } from '../../../engine/validator';
import { AlternativeSession, compareSessions, forkSession } from '../../../engine/whatIf';
import { buildExportDocument, serializeExport } from '../../../storage/exchange';
import { buildRecord, captureContent } from '../../../storage/records';
import { openSessionStore, type SessionStore } from '../../../storage/sessionStore';
import type { BrowserState, TabNode } from '../../../types/browser';
import type { NavigationEvent, Violation } from '../../../types/events';
import type { RecoveryResult } from '../../../types/recovery';
import type { ReplaySession } from '../../../types/replay';
import type { LoadedSession, StoredSessionMetadata } from '../../../types/storage';
import type { SessionComparison as EngineComparison } from '../../../types/whatIf';
import type { WorkspaceAdapter } from './WorkspaceAdapter';
import type {
  ArchivedBranchView, CheckResult, Command, CommandResult, Consistency, CorruptionMarks, CorruptionScenario, EntryView, EventView,
  HashMapStats, Outcome, RecoveryRun, SaveResult, SessionComparison, SessionHealth, SessionId, SessionKind, SessionMeta,
  SessionSnapshot, TabGraphView, TabView, ValidationCheck, WorkspaceState,
} from './types';

/* ------------------------------------------------------------------------- */
/* Presentation helpers                                                       */
/* ------------------------------------------------------------------------- */

/** Display title derived from the URL (the engine records URLs only, no page titles). */
export function titleFor(url: string): string {
  if (url === 'about:blank' || url === 'navtrace://new-tab') return 'New tab';
  const parts = url.replace(/^[a-z][a-z0-9+.-]*:\/*/i, '').split(/[/?#]/).filter(Boolean);
  if (parts.length === 0) return url;
  if (parts.length === 1) return parts[0]!;
  if (parts[0] === 'github.com') return parts.slice(1, 3).join('/') + (parts[3] ? ` · ${parts[3]}` : '');
  let last = parts[parts.length - 1]!;
  try { last = decodeURIComponent(last); } catch { /* keep the raw segment */ }
  last = last.replace(/[_-]+/g, ' ');
  return last.charAt(0).toUpperCase() + last.slice(1);
}

const OUTCOME: Record<NavigationEvent['outcome'], Outcome> = { applied: 'APPLIED', noop: 'NO_OP', rejected: 'REJECTED' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const jsonCopy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const newId = () => globalThis.crypto.randomUUID();

function hashStats(map: HashMap<unknown>): HashMapStats {
  let longestChain = 0;
  for (const b of map.buckets) longestChain = Math.max(longestChain, b.length);
  return { size: map.size, buckets: map.buckets.length, longestChain };
}

/** Ring order from headTabId following nextId. Defensive: damaged copies may have broken links. */
function ringOf(state: BrowserState): string[] {
  const ring: string[] = [];
  const seen = new Set<string>();
  let id: string | undefined = state.headTabId;
  while (id && !seen.has(id)) {
    const node = hashMapGet(state.tabs, id) as TabNode | undefined;
    if (!node) break;
    seen.add(id);
    ring.push(id);
    id = node.nextId;
  }
  return ring;
}

/* ------------------------------------------------------------------------- */
/* Open sessions                                                              */
/* ------------------------------------------------------------------------- */

interface OpenSession {
  /** Also the IndexedDB record id once saved. */
  id: SessionId;
  name: string;
  kind: SessionKind;
  /** The authoritative live engine (an alternative's own engine for alternatives). */
  engine: NavigationEngine;
  alternative: AlternativeSession | null;
  parentId?: SessionId;
  parentName?: string;
  forkedAtSeq?: number;
  /** Stored revision; 0 = never saved. */
  revision: number;
  /** Log length at the last successful save or load. */
  savedEvents: number;
  /** Event views, index = seq - 1. Built incrementally. */
  views: EventView[];
  /** Entry / branch id → position (seq) that created it; 0 = initial state. */
  created: Map<string, number>;
  /** View-model cache by engine state identity. */
  snapshots: WeakMap<BrowserState, SessionSnapshot>;
}

/** What view-model conversion needs: creation positions and a per-history cache. */
type ViewContext = Pick<OpenSession, 'created' | 'snapshots'>;

interface StoredInfo {
  meta: StoredSessionMetadata;
  /** Verification by load (cached per revision). */
  loaded: LoadedSession | null;
  loadError: string | null;
}

interface ScenarioRun {
  run: RecoveryRun;
  result: RecoveryResult;
  sessionId: SessionId;
  /** Set for a stored record's own diagnosis: approval saves a new recovered record. */
  stored?: LoadedSession;
}

const STORED_PREFIX = 'stored:';

/** Scenarios: each injects one real fault into an independent JSON copy and runs the engine's diagnosis. */
const SCENARIOS: CorruptionScenario[] = [
  { id: 'clean', name: 'Verify a clean copy', description: 'Diagnose an untouched copy of the session and its current state.', target: 'none' },
  { id: 'broken-links', name: 'Broken tab links', description: 'A next pointer in the circular tab list skips a node.', target: 'tabs' },
  { id: 'missing-active', name: 'Missing active tab', description: 'The active-tab reference points at a tab that does not exist.', target: 'tabs' },
  { id: 'invalid-history', name: 'Invalid history reference', description: 'A history-stack slot references an entry id that does not resolve.', target: 'history' },
  { id: 'damaged-branch', name: 'Damaged branch reference', description: 'An archived branch’s fork point references a missing entry.', target: 'branches' },
  { id: 'divergent-snapshot', name: 'Divergent current-state snapshot', description: 'A valid snapshot that no longer matches the state the event log produces.', target: 'snapshot' },
  { id: 'modified-event', name: 'Modified event', description: 'A recorded command was altered after it was written.', target: 'log' },
  { id: 'missing-event', name: 'Missing event', description: 'An event in the middle of the log was deleted (sequence gap).', target: 'log' },
  { id: 'truncated-log', name: 'Truncated log', description: 'The last event was cut off; the footer still expects it.', target: 'log' },
  { id: 'damaged-initial-state', name: 'Damaged initial state', description: 'The initial-state digest no longer matches: nothing can be verified.', target: 'log' },
];

export class EngineAdapter implements WorkspaceAdapter {
  readonly label = 'EngineAdapter (NavTrace engine + IndexedDB)';
  readonly isPrototype = false;

  #open = new Map<SessionId, OpenSession>();
  #activeId: SessionId;
  #listeners = new Set<() => void>();
  #state!: WorkspaceState;
  #lastResult: CommandResult | null = null;
  #consistency: Consistency = { kind: 'CONSISTENT' };
  #runs = new Map<string, ScenarioRun>();
  #runSeq = 0;
  #stored = new Map<SessionId, StoredInfo>();
  #storePromise: Promise<SessionStore | null> | null = null;
  #storageError: string | null = null;
  readonly #openStore: () => ReturnType<typeof openSessionStore>;

  constructor(options: { starter?: { name: string; commands: readonly Command[] }; openStore?: () => ReturnType<typeof openSessionStore> } = {}) {
    this.#openStore = options.openStore ?? (() => openSessionStore());
    const first = this.#createSession(options.starter?.name ?? 'untitled-session', new NavigationEngine(), null);
    this.#activeId = first.id;
    for (const c of options.starter?.commands ?? []) this.#dispatch(first, c);
    this.#lastResult = null;
    this.#consistency = { kind: 'CONSISTENT' };
    this.#refresh();
  }

  /* ---------------- store ---------------- */

  #store(): Promise<SessionStore | null> {
    if (!this.#storePromise) {
      this.#storePromise = this.#openStore().then(
        (r) => {
          if (r.ok) return r.value;
          this.#storageError = r.error.message;
          this.#refresh();
          return null;
        },
        (e: unknown) => {
          this.#storageError = e instanceof Error ? e.message : String(e);
          this.#refresh();
          return null;
        },
      );
    }
    return this.#storePromise;
  }

  /** Closes the IndexedDB connection (tests, teardown). */
  async dispose(): Promise<void> {
    const store = this.#storePromise ? await this.#storePromise : null;
    store?.close();
    this.#storePromise = null;
  }

  /* ---------------- sessions in memory ---------------- */

  #createSession(name: string, engine: NavigationEngine, alternative: AlternativeSession | null, extra: Partial<OpenSession> = {}): OpenSession {
    const s: OpenSession = {
      id: newId(), name, kind: alternative ? 'alternative' : 'original', engine, alternative,
      revision: 0, savedEvents: 0, views: [], created: new Map(), snapshots: new WeakMap(), ...extra,
    };
    const init = engine.initialState;
    for (const e of hashMapValues(init.entries)) s.created.set(e.id, 0);
    for (const b of init.archive) s.created.set(b.id, 0);
    this.#open.set(s.id, s);
    return s;
  }

  get #active(): OpenSession {
    return this.#open.get(this.#activeId)!;
  }

  #activate(s: OpenSession) {
    this.#activeId = s.id;
    this.#lastResult = null;
    this.#consistency = { kind: 'CONSISTENT' };
    this.#refresh();
  }

  #metaOf(s: OpenSession): SessionMeta {
    const events = s.engine.log.length;
    return {
      id: s.id, name: s.name, kind: s.kind, parentId: s.parentId, parentName: s.parentName, forkedAtSeq: s.forkedAtSeq,
      revision: s.revision, dirty: s.revision > 0 && events !== s.savedEvents, unsaved: s.revision === 0,
      eventCount: events, health: 'HEALTHY',
    };
  }

  /* ---------------- view models ---------------- */

  #snapshot(s: ViewContext, state: BrowserState, position: number): SessionSnapshot {
    const cached = s.snapshots.get(state);
    if (cached) return cached.position === position ? cached : { ...cached, position };
    const tabs: Record<string, TabView> = {};
    for (const node of hashMapValues(state.tabs)) {
      tabs[node.id] = { id: node.id, currentEntryId: node.history.current, back: [...node.history.back], forward: [...node.history.forward] };
    }
    const entries: Record<string, EntryView> = {};
    for (const e of hashMapValues(state.entries)) {
      entries[e.id] = { id: e.id, url: e.url, title: titleFor(e.url), parentId: e.parentId, tabId: e.tabId, createdAtSeq: s.created.get(e.id) ?? 0 };
    }
    const archived: ArchivedBranchView[] = state.archive.map((b) => ({
      id: b.id, tabId: b.tabId, forkEntryId: b.forkEntryId, entries: [...b.entryIds], archivedAtSeq: s.created.get(b.id) ?? 0,
    }));
    const graphs: Record<string, TabGraphView> = {};
    for (const tabId of Object.keys(tabs)) {
      const g = getNavigationGraph(state, tabId as TabNode['id']);
      if (g) {
        graphs[tabId] = {
          tabId: g.tabId, rootId: g.rootId, currentId: g.currentId,
          nodes: g.nodes.map((n) => ({ id: n.id, status: n.status, branchId: n.branchId, depth: n.depth })),
          edges: g.edges.map((e) => ({ from: e.from, to: e.to })),
        };
      }
    }
    const snap: SessionSnapshot = {
      position, tabs, ring: ringOf(state), activeTabId: state.activeTabId, entries, archived,
      digest: engineStateDigest(state), graphs, indexes: { entries: hashStats(state.entries), tabs: hashStats(state.tabs) },
    };
    s.snapshots.set(state, snap);
    return snap;
  }

  /** Converts a deliberately damaged state copy without the query API (which assumes a valid state). */
  #damagedSnapshot(s: ViewContext, state: BrowserState, position: number): SessionSnapshot {
    const tabs: Record<string, TabView> = {};
    for (const node of hashMapValues(state.tabs)) {
      tabs[node.id] = { id: node.id, currentEntryId: node.history.current, back: [...node.history.back], forward: [...node.history.forward] };
    }
    const entries: Record<string, EntryView> = {};
    for (const e of hashMapValues(state.entries)) {
      entries[e.id] = { id: e.id, url: e.url, title: titleFor(e.url), parentId: e.parentId, tabId: e.tabId, createdAtSeq: s.created.get(e.id) ?? 0 };
    }
    let digest: string;
    try { digest = stateDigest(state); } catch { digest = 'unavailable'; }
    return {
      position, tabs, ring: ringOf(state), activeTabId: state.activeTabId, entries,
      archived: state.archive.map((b) => ({ id: b.id, tabId: b.tabId, forkEntryId: b.forkEntryId, entries: [...b.entryIds], archivedAtSeq: s.created.get(b.id) ?? 0 })),
      digest,
    };
  }

  #eventView(s: OpenSession, ev: NavigationEvent, before: BrowserState, after: BrowserState): EventView {
    for (let n = before.counters.nextEntryId; n < after.counters.nextEntryId; n++) s.created.set(`entry-${n}`, ev.seq);
    for (let n = before.counters.nextBranchId; n < after.counters.nextBranchId; n++) s.created.set(`branch-${n}`, ev.seq);
    const prior = new Set(before.archive.map((b) => b.id));
    const archivedBranchId = before === after ? undefined : after.archive.find((b) => !prior.has(b.id))?.id;
    const command = (isObject(ev.command) && typeof ev.command.type === 'string' ? ev.command : { type: ev.commandType ?? 'UNKNOWN' }) as Command;
    const v = ev.validation;
    const structural: CheckResult = v.preState === 'invalid' || v.violations.some((x) => x.kind === 'structural') ? 'FAIL' : 'PASS';
    const transition: CheckResult = v.candidate === 'not-evaluated' ? 'SKIPPED' : v.violations.some((x) => x.kind === 'transition') ? 'FAIL' : 'PASS';
    const detail = v.violations[0] ? ` · ${v.violations[0].message}` : '';
    return {
      seq: ev.seq,
      command,
      tabId: ev.tabs.target ?? ev.tabs.activeAfter,
      outcome: OUTCOME[ev.outcome],
      structural,
      transition,
      reason: ev.reason ? `${ev.reason}${detail}` : undefined,
      digestBefore: ev.stateDigestBefore,
      digestAfter: ev.stateDigestAfter,
      archivedBranchId,
      restoredBranchId: ev.outcome === 'applied' && command.type === 'RESTORE_BRANCH' ? command.branchId : undefined,
    };
  }

  /** Builds missing event views (e.g. after loading a stored session) from the engine's verified timeline. */
  #ensureViews(s: OpenSession) {
    const log = s.engine.log;
    if (s.views.length >= log.length) return;
    const timeline = engineTimeline(s.engine);
    const stateAt = (p: number): BrowserState => {
      if (p === 0) return s.engine.initialState;
      const r = timeline.stateAt(p);
      if (!r.ok) throw new Error(`replay failed at #${p}: ${r.failure.message}`);
      return r.state;
    };
    let before = stateAt(s.views.length);
    for (let i = s.views.length; i < log.length; i++) {
      const after = i + 1 === log.length ? s.engine.state : stateAt(i + 1);
      s.views.push(this.#eventView(s, log[i]!, before, after));
      before = after;
    }
  }

  #dispatch(s: OpenSession, command: Command): EventView {
    this.#ensureViews(s);
    const before = s.engine.state;
    const ev = s.engine.dispatch(command);
    const view = this.#eventView(s, ev, before, s.engine.state);
    s.views.push(view);
    this.#consistency = view.outcome === 'REJECTED' ? { kind: 'REJECTED', seq: view.seq, reason: view.reason ?? 'Rejected' } : { kind: 'CONSISTENT' };
    return view;
  }

  #refresh() {
    const s = this.#active;
    this.#ensureViews(s);
    this.#state = {
      session: this.#metaOf(s),
      snapshot: this.#snapshot(s, s.engine.state, s.engine.log.length),
      events: s.views.slice(),
      consistency: this.#consistency,
      lastResult: this.#lastResult,
    };
    for (const l of this.#listeners) l();
  }

  /* ---------------- WorkspaceAdapter: live state ---------------- */

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  getState = (): WorkspaceState => this.#state;

  execute(command: Command): CommandResult {
    const s = this.#active;
    const event = this.#dispatch(s, command);
    this.#lastResult = { event, snapshot: this.#snapshot(s, s.engine.state, s.engine.log.length) };
    this.#refresh();
    return this.#lastResult;
  }

  validate(): ValidationCheck[] {
    const state = this.#active.engine.state;
    return structuralChecks(validateState(state), {
      ring: `${ringOf(state).length} nodes`, active: state.activeTabId,
      entries: `${state.entries.size} entries resolve`, branches: `${state.archive.length} branches`,
    });
  }

  async getStateAt(position: number): Promise<SessionSnapshot> {
    const s = this.#active;
    if (position === s.engine.log.length) return this.#state.snapshot;
    const r = engineTimeline(s.engine).stateAt(position);
    if (!r.ok) throw new Error(r.failure.message);
    return this.#snapshot(s, r.state, position);
  }

  /* ---------------- What-if ---------------- */

  async #ensureOpen(id: SessionId): Promise<OpenSession> {
    const open = this.#open.get(id);
    if (open) return open;
    const store = await this.#store();
    if (!store) throw new Error('Local storage is unavailable, so the saved session cannot be opened.');
    const info = await this.#verifyStored(store, id);
    const loaded = info.loaded;
    if (!loaded) throw new Error(info.loadError ?? `Session ${id} could not be loaded.`);
    const engine = loaded.alternative?.engine ?? loaded.engine;
    if (!engine) {
      const why = loaded.recovery.report.failure?.message ?? loaded.status;
      throw new Error(`“${loaded.metadata.label ?? id}” is ${loaded.status} (${why}). It was not opened and nothing was changed.`);
    }
    const parent = loaded.metadata.parentRecordId;
    const s = this.#createSession(loaded.metadata.label ?? id, engine, loaded.alternative, {
      id: loaded.metadata.id,
      parentId: parent ?? undefined,
      parentName: parent ? (this.#open.get(parent)?.name ?? this.#stored.get(parent)?.meta.label ?? parent) : undefined,
      forkedAtSeq: loaded.lineage?.parent.position,
      revision: loaded.metadata.revision,
      savedEvents: engine.log.length,
    });
    // The verified engine now belongs to the open session; a later listing re-verifies from storage.
    this.#stored.delete(id);
    return s;
  }

  async fork(position: number, name: string, parentId: SessionId = this.#activeId): Promise<SessionMeta> {
    const parent = await this.#ensureOpen(parentId);
    const result = forkSession(parent.alternative ?? parent.engine, {
      position, label: name, id: newId(), ...(parent.alternative ? {} : { parentId: parent.id }),
    });
    if (!result.ok) throw new Error(`Fork failed (${result.failure.code}): ${result.failure.message}`);
    const alt = result.alternative;
    const s = this.#createSession(name, alt.engine, alt, { id: alt.lineage.id, parentId: parent.id, parentName: parent.name, forkedAtSeq: position });
    this.#refresh();
    return this.#metaOf(s);
  }

  async compare(aId: SessionId, bId: SessionId): Promise<SessionComparison> {
    const a = await this.#ensureOpen(aId);
    const b = await this.#ensureOpen(bId);
    const src = (s: OpenSession) => s.alternative ?? s.engine;
    // Parents of either side that are open serve as context, so siblings forked at different positions are recognised.
    const context = [a.parentId, b.parentId]
      .filter((id): id is string => !!id && id !== a.id && id !== b.id)
      .map((id) => this.#open.get(id))
      .filter((s): s is OpenSession => !!s)
      .map(src);
    const r = compareSessions(src(a), src(b), { context });
    if (!r.ok) throw new Error(`Comparison failed (${r.failure.code}): ${r.failure.message}`);
    return this.#comparisonView(a, b, r.comparison);
  }

  #comparisonView(a: OpenSession, b: OpenSession, c: EngineComparison): SessionComparison {
    const snapA = this.#snapshot(a, a.engine.state, a.engine.log.length);
    const snapB = this.#snapshot(b, b.engine.state, b.engine.log.length);
    const both = c.tabs.filter((t) => t.presentIn === 'both' && t.left && t.right);
    const chosen = both.find((t) => t.tab.id === c.activeTab.left.id && t.tab.scope === c.activeTab.left.scope) ?? both[0] ?? null;
    let tabId: string;
    let sharedPath: string[] = [];
    let pathA: string[];
    let pathB: string[];
    if (chosen && chosen.left && chosen.right) {
      const k = chosen.sharedPathLength ?? 0;
      tabId = chosen.tab.id;
      sharedPath = chosen.left.path.slice(0, k).map((x) => x.id);
      pathA = chosen.left.path.slice(k).map((x) => x.id);
      pathB = chosen.right.path.slice(k).map((x) => x.id);
    } else {
      // No tab in common: show each side's active path in full (nothing is shared).
      tabId = snapA.activeTabId;
      const path = (snap: SessionSnapshot, t: string) => {
        const tab = snap.tabs[t];
        return tab ? [...tab.back, tab.currentEntryId, ...[...tab.forward].reverse()] : [];
      };
      pathA = path(snapA, snapA.activeTabId);
      pathB = path(snapB, snapB.activeTabId);
    }
    const derived = c.relationship.kind === 'SHARED_HISTORY';
    return {
      a: this.#metaOf(a), b: this.#metaOf(b),
      lineage: derived ? 'DERIVED' : 'INDEPENDENT',
      divergenceSeq: c.relationship.commonAncestor?.position ?? null,
      divergenceEntryId: sharedPath[sharedPath.length - 1] ?? null,
      tabId, sharedPath, pathA, pathB,
      onlyA: c.entries.createdLeft.map((e) => e.entry.id),
      onlyB: c.entries.createdRight.map((e) => e.entry.id),
      archivedOnlyA: c.branches.createdLeft.map((x) => x.id),
      archivedOnlyB: c.branches.createdRight.map((x) => x.id),
      tabsOnlyA: c.tabs.filter((t) => t.presentIn === 'left').map((t) => t.tab.id),
      tabsOnlyB: c.tabs.filter((t) => t.presentIn === 'right').map((t) => t.tab.id),
      snapshotA: snapA, snapshotB: snapB,
      relationship: { kind: c.relationship.kind, ancestry: c.relationship.ancestry, explanation: c.relationship.explanation },
    };
  }

  /* ---------------- Sessions (IndexedDB) ---------------- */

  async #verifyStored(store: SessionStore, id: SessionId, meta?: StoredSessionMetadata): Promise<StoredInfo> {
    const cached = this.#stored.get(id);
    if (cached && (!meta || cached.meta.revision === meta.revision)) return cached;
    const r = await store.load(id);
    const info: StoredInfo = r.ok
      ? { meta: r.value.metadata, loaded: r.value, loadError: null }
      : { meta: meta ?? ({ id, label: id, revision: 0, kind: 'NORMAL', eventCount: 0, parentRecordId: null } as unknown as StoredSessionMetadata), loaded: null, loadError: `${r.error.code}: ${r.error.message}` };
    this.#stored.set(id, info);
    return info;
  }

  #storedMeta(info: StoredInfo, all: Map<string, StoredSessionMetadata>): SessionMeta {
    const m = info.meta;
    const status = info.loaded?.status;
    const health: SessionHealth = !info.loaded ? 'DAMAGED'
      : status === 'HEALTHY' || status === 'FULLY_RECOVERED' ? 'HEALTHY'
        : status === 'PARTIAL_RECOVERY_AVAILABLE' ? 'RECOVERY_AVAILABLE' : 'DAMAGED';
    const parent = m.parentRecordId;
    return {
      id: m.id, name: m.label ?? m.id, kind: m.kind === 'ALTERNATIVE' ? 'alternative' : 'original',
      parentId: parent ?? undefined,
      parentName: parent ? (this.#open.get(parent)?.name ?? all.get(parent)?.label ?? 'deleted parent') : undefined,
      forkedAtSeq: info.loaded?.lineage?.parent.position,
      revision: m.revision, dirty: false, unsaved: false, eventCount: m.eventCount, health,
    };
  }

  async listSessions(): Promise<SessionMeta[]> {
    const out: SessionMeta[] = [];
    const seen = new Set<string>();
    const active = this.#active;
    out.push(this.#metaOf(active));
    seen.add(active.id);
    const store = await this.#store();
    if (store) {
      const listed = await store.list();
      if (listed.ok) {
        const all = new Map(listed.value.map((m) => [m.id, m]));
        const sorted = [...listed.value].sort((x, y) => (y.updatedAt ?? '').localeCompare(x.updatedAt ?? ''));
        for (const m of sorted) {
          if (seen.has(m.id)) continue;
          const open = this.#open.get(m.id);
          if (open) out.push(this.#metaOf(open));
          else out.push(this.#storedMeta(await this.#verifyStored(store, m.id, m), all));
          seen.add(m.id);
        }
      }
    }
    for (const s of this.#open.values()) if (!seen.has(s.id)) out.push(this.#metaOf(s));
    return out;
  }

  async newSession(name: string): Promise<SessionMeta> {
    const s = this.#createSession(name, new NavigationEngine(), null);
    this.#activate(s);
    return this.#metaOf(s);
  }

  async loadSession(id: SessionId): Promise<SessionMeta> {
    const s = await this.#ensureOpen(id);
    this.#activate(s);
    return this.#metaOf(s);
  }

  async #parentRecordId(store: SessionStore, s: OpenSession): Promise<string | null> {
    if (!s.parentId) return null;
    const exists = await store.exists(s.parentId);
    return exists.ok && exists.value ? s.parentId : null;
  }

  async saveSession(): Promise<SaveResult> {
    const store = await this.#store();
    if (!store) return { ok: false, reason: 'STORAGE_UNAVAILABLE', detail: this.#storageError ?? 'IndexedDB could not be opened in this browser.' };
    const s = this.#active;
    const source = s.alternative ?? s.engine;
    const events = s.engine.log.length;
    const r = s.revision === 0
      ? await store.save(source, { id: s.id, label: s.name, parentRecordId: await this.#parentRecordId(store, s) })
      : await store.update(s.id, source, { expectedRevision: s.revision });
    if (!r.ok) {
      if (r.error.code === 'REVISION_CONFLICT') {
        const listed = await store.list();
        const stored = listed.ok ? listed.value.find((m) => m.id === s.id)?.revision : undefined;
        return { ok: false, reason: 'CONFLICT', storedRevision: stored ?? -1, localRevision: s.revision };
      }
      if (r.error.code === 'STORAGE_UNAVAILABLE' || r.error.code === 'QUOTA_EXCEEDED') {
        return { ok: false, reason: 'STORAGE_UNAVAILABLE', detail: r.error.message };
      }
      return { ok: false, reason: 'ERROR', detail: `${r.error.code}: ${r.error.message}` };
    }
    s.revision = r.value.revision;
    s.savedEvents = events;
    this.#refresh();
    return { ok: true, revision: s.revision };
  }

  async saveSessionAsCopy(name: string): Promise<SessionMeta> {
    const store = await this.#store();
    if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
    const s = this.#active;
    const r = await store.save(s.alternative ?? s.engine, { id: newId(), label: name, parentRecordId: await this.#parentRecordId(store, s) });
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    const info = await this.#verifyStored(store, r.value.id, r.value);
    return this.#storedMeta(info, new Map([[r.value.id, r.value]]));
  }

  async renameSession(id: SessionId, name: string): Promise<void> {
    const open = this.#open.get(id);
    const storedRevision = open ? open.revision : this.#stored.get(id)?.meta.revision ?? 0;
    if (storedRevision > 0) {
      const store = await this.#store();
      if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
      const r = await store.rename(id, name, { expectedRevision: storedRevision });
      if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
      if (open) open.revision = r.value.revision;
      this.#stored.delete(id);
    }
    if (open) open.name = name;
    for (const s of this.#open.values()) if (s.parentId === id) s.parentName = name;
    this.#refresh();
  }

  async deleteSession(id: SessionId): Promise<void> {
    if (id === this.#activeId) throw new Error('Load another session before deleting the open one.');
    const open = this.#open.get(id);
    const revision = open ? open.revision : this.#stored.get(id)?.meta.revision;
    if (!open || open.revision > 0) {
      const store = await this.#store();
      if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
      const r = await store.delete(id, revision ? { expectedRevision: revision } : {});
      if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    }
    this.#open.delete(id);
    this.#stored.delete(id);
    this.#refresh();
  }

  async importSession(json: string): Promise<SessionMeta> {
    const store = await this.#store();
    if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable, so nothing can be imported.');
    // GENERATE: imported records get new ids, so re-importing an export never collides with an existing record.
    const r = await store.importRecords(json, { idPolicy: 'GENERATE' });
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}.`);
    const first = r.value.imported[0];
    if (!first) throw new Error('The file contains no sessions.');
    const all = new Map(r.value.imported.map((m) => [m.id, m]));
    return this.#storedMeta(await this.#verifyStored(store, first.id, first), all);
  }

  async exportSession(id: SessionId): Promise<string> {
    const open = this.#open.get(id);
    if (open && (open.revision === 0 || open.engine.log.length !== open.savedEvents)) {
      // Export what is open now (verified by replay), not an older stored revision.
      const captured = captureContent(open.alternative ?? open.engine);
      if (!captured.ok) throw new Error(`${captured.error.code}: ${captured.error.message}`);
      const store = await this.#store();
      const parentRecordId = store ? await this.#parentRecordId(store, open) : null;
      const record = buildRecord(captured.content, {
        id: open.id, label: open.name, revision: Math.max(open.revision, 1), parentRecordId, createdAt: null, updatedAt: null, recoveredFrom: null,
      });
      return serializeExport(buildExportDocument([record]));
    }
    const store = await this.#store();
    if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
    const r = await store.exportRecords([id]);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return serializeExport(r.value);
  }

  storageAvailable(): boolean {
    return this.#storageError === null && typeof (globalThis as { indexedDB?: unknown }).indexedDB !== 'undefined';
  }

  /* ---------------- Recovery Lab ---------------- */

  /** Fault-injection scenarios, plus one entry per saved record that failed verification when last listed. */
  listScenarios(): CorruptionScenario[] {
    const damaged: CorruptionScenario[] = [];
    for (const [id, info] of this.#stored) {
      const status = info.loaded?.status;
      if (status === 'HEALTHY' || status === 'FULLY_RECOVERED') continue;
      damaged.push({
        id: `${STORED_PREFIX}${id}`, name: `Saved session “${info.meta.label ?? id}”`,
        description: `Diagnose the stored record as saved (${status ?? 'unreadable'}); no fault is injected.`, target: 'log',
      });
    }
    return [...SCENARIOS, ...damaged];
  }

  async #runStored(id: string): Promise<RecoveryRun> {
    const store = await this.#store();
    if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
    const info = await this.#verifyStored(store, id);
    if (!info.loaded) throw new Error(info.loadError ?? 'The record could not be read.');
    const loaded = info.loaded;
    const result = loaded.recovery;
    const report = result.report;
    const raw = await store.getRecord(id);
    const ctx: ViewContext = { created: new Map(), snapshots: new WeakMap() };
    const initial = raw.ok ? (raw.value.session.initialState as BrowserState) : null;
    const damagedState = result.verifiedState ?? initial;
    if (!damagedState) throw new Error('The record has no readable state to show.');
    const N = report.session.eventsPresent;
    const run: RecoveryRun = {
      runId: `run-${++this.#runSeq}`, scenarioId: `${STORED_PREFIX}${id}`, status: result.status,
      inconsistency: report.failure?.message ?? null,
      firstFailingSeq: report.session.firstFailingPosition, lastVerifiedSeq: result.verifiedPosition, totalEvents: N,
      proposal: report.decisions.join(' ') || 'No action required.',
      potentialLossEvents: result.status === 'PARTIAL_RECOVERY_AVAILABLE' ? N - result.verifiedPosition : result.status === 'UNRECOVERABLE' ? N : 0,
      damaged: this.#damagedSnapshot(ctx, damagedState, N),
      marks: report.session.firstFailingPosition != null ? { events: [report.session.firstFailingPosition] } : {},
      recovered: result.verifiedState ? this.#snapshot(ctx, result.verifiedState, result.verifiedPosition) : null,
      checks: recoveryChecks(report, damagedState, result.status === 'UNRECOVERABLE'),
      approved: false,
    };
    this.#runs.set(run.runId, { run, result, sessionId: this.#activeId, stored: loaded });
    return run;
  }

  async runScenario(scenarioId: string): Promise<RecoveryRun> {
    // Let the UI paint its "running" state; the diagnosis itself is synchronous.
    await new Promise((r) => setTimeout(r, 0));
    if (scenarioId.startsWith(STORED_PREFIX)) return this.#runStored(scenarioId.slice(STORED_PREFIX.length));
    const s = this.#active;
    const N = s.engine.log.length;
    // Independent JSON copies: the live engine, its log and its frozen state are only read.
    const session = jsonCopy(captureSession(s.engine)) as ReplaySession;
    const state = jsonCopy(s.engine.state) as BrowserState;
    const liveDigest = engineStateDigest(s.engine.state);
    let current: BrowserState | null = null;
    let damaged = state;
    const marks: CorruptionMarks = {};
    const tabNode = (st: BrowserState, id: string) => hashMapGet(st.tabs, id) as TabNode;
    const needEvents = (n: number) => {
      if (N < n) throw new Error(`This scenario needs at least ${n} recorded event${n === 1 ? '' : 's'}; the session has ${N}.`);
    };
    let injected = '';

    switch (scenarioId) {
      case 'clean':
        current = state;
        break;
      case 'broken-links': {
        const ring = ringOf(state);
        const a = ring[0]!;
        const skip = ring.length > 2 ? ring[2]! : 'tab-999';
        tabNode(state, a).nextId = skip as TabNode['id'];
        marks.links = [[a, skip]];
        if (ring.length > 2) marks.tabs = [ring[1]!];
        injected = `${a}.nextId set to ${skip}`;
        current = state;
        break;
      }
      case 'missing-active':
        state.activeTabId = 'tab-999';
        marks.activeMissing = true;
        injected = 'activeTabId set to tab-999';
        current = state;
        break;
      case 'invalid-history': {
        const node = hashMapValues(state.tabs).find((t) => t.history.back.length > 0) ?? tabNode(state, state.activeTabId);
        if (node.history.back.length) node.history.back[node.history.back.length - 1] = 'entry-9999';
        else node.history.current = 'entry-9999';
        marks.entries = ['entry-9999'];
        marks.tabs = [node.id];
        injected = `${node.id} history references entry-9999`;
        current = state;
        break;
      }
      case 'damaged-branch': {
        const b = state.archive[0];
        if (!b) throw new Error('This session has no archived branch to damage. Go Back, then visit a different page, and run it again.');
        b.forkEntryId = 'entry-9999';
        marks.branches = [b.id];
        injected = `${b.id}.forkEntryId set to entry-9999`;
        current = state;
        break;
      }
      case 'divergent-snapshot': {
        const timeline = engineTimeline(s.engine);
        let earlier: BrowserState | null = null;
        let at = -1;
        for (let p = N - 1; p >= 0 && !earlier; p--) {
          const r = timeline.stateAt(p);
          if (r.ok && r.stateDigest !== liveDigest) { earlier = r.state; at = p; }
        }
        if (!earlier) throw new Error('Every earlier state equals the current one, so no divergent snapshot exists. Run a few commands first.');
        current = jsonCopy(earlier);
        damaged = current;
        const tab = current.activeTabId;
        marks.tabs = [tab];
        marks.entries = [tabNode(current, tab).history.current];
        injected = `stored snapshot replaced by the valid state at #${at}`;
        break;
      }
      case 'modified-event': {
        needEvents(1);
        const k = Math.max(1, Math.ceil(N * 0.6));
        const ev = session.events[k - 1]!;
        ev.command = { type: 'VISIT', url: 'https://tampered.example/' };
        marks.events = [k];
        injected = `event #${k} command replaced`;
        break;
      }
      case 'missing-event': {
        needEvents(2);
        const k = Math.max(1, Math.floor(N / 2));
        session.events.splice(k - 1, 1);
        marks.events = [k];
        injected = `event #${k} deleted`;
        break;
      }
      case 'truncated-log':
        needEvents(1);
        session.events.pop();
        marks.events = [N];
        injected = `event #${N} cut off`;
        break;
      case 'damaged-initial-state':
        session.initialStateDigest = 'ffffffffffffffff';
        injected = 'initialStateDigest overwritten';
        break;
      default:
        throw new Error(`Unknown scenario ${scenarioId}`);
    }

    const result = current ? diagnoseSession(session, { currentState: current }) : diagnoseSession(session);
    const report = result.report;
    const kinds = new Set(report.currentState.corruptionKinds);
    // Highlight only what the diagnosis actually found.
    if (marks.links && !kinds.has('TAB_LINKS')) { delete marks.links; delete marks.tabs; }
    if (marks.activeMissing && !kinds.has('ACTIVE_TAB')) delete marks.activeMissing;
    if (scenarioId === 'invalid-history' && !kinds.has('ENTRIES') && !kinds.has('HISTORY')) { delete marks.entries; delete marks.tabs; }
    if (marks.branches && !kinds.has('BRANCHES')) delete marks.branches;
    if (scenarioId === 'divergent-snapshot' && report.currentState.matchesVerifiedState !== false) { delete marks.entries; delete marks.tabs; }
    if (marks.events) {
      if (report.session.firstFailingPosition != null) marks.events = [report.session.firstFailingPosition];
      else if (!report.session.footerFailure) delete marks.events;
    }

    let recovered: SessionSnapshot | null = null;
    const checks = recoveryChecks(report, damaged, result.status === 'UNRECOVERABLE');
    if (result.status === 'FULLY_RECOVERED') {
      // The existing recovery engine rebuilds the verified state (an independent engine, never the live one).
      const rebuilt = resumeRecovered(result);
      recovered = this.#snapshot(s, rebuilt.state, rebuilt.log.length);
      const same = engineStateDigest(rebuilt.state) === liveDigest;
      checks.push({ id: 'rebuilt', label: 'Rebuilt state equals the live session', result: same ? 'PASS' : 'FAIL', detail: same ? recovered.digest : `${recovered.digest} ≠ ${liveDigest}` });
    } else if (result.verifiedState) {
      recovered = this.#snapshot(s, result.verifiedState, result.verifiedPosition);
    }

    const total = report.session.eventsPresent;
    const lost = result.status === 'PARTIAL_RECOVERY_AVAILABLE' ? Math.max(N, total) - result.verifiedPosition : result.status === 'UNRECOVERABLE' ? N : 0;
    const run: RecoveryRun = {
      runId: `run-${++this.#runSeq}`,
      scenarioId,
      status: result.status,
      inconsistency: report.failure ? `${report.failure.message}${injected ? ` (injected: ${injected})` : ''}` : null,
      firstFailingSeq: report.session.firstFailingPosition,
      lastVerifiedSeq: result.verifiedPosition,
      totalEvents: Math.max(N, total),
      proposal: report.decisions.join(' ') || 'No action required.',
      potentialLossEvents: lost,
      damaged: this.#damagedSnapshot(s, damaged, N),
      marks,
      recovered,
      checks,
      approved: false,
    };
    this.#runs.set(run.runId, { run, result, sessionId: s.id });
    return run;
  }

  async approvePartialRecovery(runId: string): Promise<RecoveryRun> {
    const entry = this.#runs.get(runId);
    if (!entry) throw new Error('Unknown recovery run');
    const { run, result } = entry;
    if (result.status !== 'PARTIAL_RECOVERY_AVAILABLE') throw new Error(`The run is ${result.status}; there is nothing to approve.`);
    if (entry.stored) {
      // A saved record: the approved continuation is stored as a NEW record; the damaged original is left untouched.
      const store = await this.#store();
      if (!store) throw new Error(this.#storageError ?? 'Local storage is unavailable.');
      const label = `${entry.stored.metadata.label ?? entry.stored.metadata.id} (recovered)`;
      const saved = await store.saveAcceptedRecovery(entry.stored, { acceptHistoryLoss: true, verifiedPosition: result.verifiedPosition }, { id: newId(), label });
      if (!saved.ok) throw new Error(`${saved.error.code}: ${saved.error.message}`);
      const next: RecoveryRun = { ...run, approved: true, proposal: `${run.proposal} Saved the verified prefix as “${label}”; the damaged record was not changed.` };
      this.#runs.set(runId, { ...entry, run: next });
      return next;
    }
    // Explicit approval restating the reviewed verified position (the engine refuses anything else).
    const accepted = acceptPartialRecovery(result, { acceptHistoryLoss: true, verifiedPosition: result.verifiedPosition });
    const s = this.#open.get(entry.sessionId) ?? this.#active;
    const next: RecoveryRun = {
      ...run,
      approved: true,
      recovered: this.#snapshot(s, accepted.engine.state, accepted.engine.log.length),
    };
    this.#runs.set(runId, { ...entry, run: next });
    return next;
  }
}

/* ------------------------------------------------------------------------- */
/* Validation reports → UI checks                                            */
/* ------------------------------------------------------------------------- */

const CHECK_GROUPS: Array<{ id: string; label: string; codes: string[]; pass: keyof PassDetails }> = [
  { id: 'ring', label: 'Tab ring is closed and unique', codes: ['NO_TABS', 'TAB_KEY_MISMATCH', 'BROKEN_TAB_LINK', 'NON_RECIPROCAL_TAB_LINK', 'RING_TRAVERSAL_MISMATCH', 'HEAD_TAB_MISSING'], pass: 'ring' },
  { id: 'active', label: 'Active tab exists in ring', codes: ['ACTIVE_TAB_MISSING'], pass: 'active' },
  { id: 'stacks', label: 'Stack entries resolve', codes: ['ENTRY_MISSING', 'ORPHAN_ENTRY', 'ENTRY_KEY_MISMATCH', 'ENTRY_TAB_MISMATCH', 'INVALID_ENTRY_URL', 'DUPLICATE_ENTRY_REFERENCE'], pass: 'entries' },
  { id: 'ancestry', label: 'Parent links form a tree', codes: ['INVALID_PARENT', 'UNREACHABLE_ENTRY', 'NAVIGATION_CYCLE'], pass: 'ancestry' },
  { id: 'branches', label: 'Branch references resolve', codes: ['INVALID_BRANCH'], pass: 'branches' },
];

interface PassDetails { ring: string; active: string; entries: string; ancestry?: string; branches: string }

/** Groups the validator's violations into the dashboard's structural checks; anything else is reported separately. */
function structuralChecks(violations: readonly Violation[], pass: PassDetails): ValidationCheck[] {
  const known = new Set(CHECK_GROUPS.flatMap((g) => g.codes));
  const checks: ValidationCheck[] = CHECK_GROUPS.map((g) => {
    const found = violations.filter((v) => g.codes.includes(v.code));
    return found.length
      ? { id: g.id, label: g.label, result: 'FAIL', detail: `${found[0]!.code}: ${found[0]!.message}${found.length > 1 ? ` (+${found.length - 1})` : ''}` }
      : { id: g.id, label: g.label, result: 'PASS', detail: pass[g.pass] ?? 'acyclic' };
  });
  const other = violations.filter((v) => !known.has(v.code));
  checks.push(other.length
    ? { id: 'other', label: 'Hash maps, ids and counters', result: 'FAIL', detail: `${other[0]!.code}: ${other[0]!.message}` }
    : { id: 'other', label: 'Hash maps, ids and counters', result: 'PASS', detail: 'consistent' });
  return checks;
}

function recoveryChecks(report: RecoveryResult['report'], damaged: BrowserState, unrecoverable: boolean): ValidationCheck[] {
  const cs = report.currentState;
  const checks: ValidationCheck[] = cs.supplied
    ? structuralChecks(cs.structuralViolations, {
      ring: `${ringOf(damaged).length} nodes`, active: damaged.activeTabId, entries: 'all references found', branches: `${damaged.archive.length} branches`,
    })
    : [];
  checks.push({
    id: 'digest', label: 'Snapshot matches log replay',
    result: cs.matchesVerifiedState === null ? 'SKIPPED' : cs.matchesVerifiedState ? 'PASS' : 'FAIL',
    detail: cs.matchesVerifiedState === null ? (cs.supplied ? 'nothing verified to compare with' : 'no snapshot supplied') : cs.matchesVerifiedState ? 'identical' : cs.differences.slice(0, 2).join('; '),
  });
  const ses = report.session;
  const failure = ses.replayFailure ?? ses.footerFailure;
  checks.push({
    id: 'log', label: 'Event log verifies end to end',
    result: failure ? 'FAIL' : 'PASS',
    detail: failure ? `${failure.code}${failure.position != null ? ` at #${failure.position}` : ''}` : `#1–#${ses.eventsPresent}`,
  });
  if (unrecoverable) checks.push({ id: 'initial', label: 'Initial state verifies', result: 'FAIL', detail: report.failure?.code ?? 'unverified' });
  return checks;
}
