import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { EntryId, EntryView, SessionComparison, SessionSnapshot, TabId } from '../../engine-bridge/types';

export type NodeStatus = 'current' | 'back' | 'forward' | 'archived' | 'history' | 'shared' | 'side-a' | 'side-b';
export type GraphTone = 'live' | 'replay';

export interface EntryNodeData extends Record<string, unknown> {
  entry: EntryView;
  status: NodeStatus;
  tone: GraphTone;
  tag?: string;
  root?: boolean;
  branchId?: string;
  dim?: boolean;
}

export type EntryNode = Node<EntryNodeData, 'entry'>;

const COL = 206;
const ROW = 86;

const EDGE: Record<string, { stroke: string; dash?: string; width: number }> = {
  active: { stroke: '#426BFF', width: 2 },
  'active-replay': { stroke: '#8960D8', width: 2 },
  forward: { stroke: '#7296FF', dash: '2 5', width: 1.6 },
  'forward-replay': { stroke: '#AE91F0', dash: '2 5', width: 1.6 },
  archived: { stroke: '#FF6537', dash: '6 5', width: 1.6 },
  history: { stroke: '#3A3A46', width: 1.2 },
  shared: { stroke: '#9A9AA6', width: 2 },
  'side-a': { stroke: '#426BFF', width: 2 },
  'side-b': { stroke: '#8960D8', width: 2 },
};

function edge(source: string, target: string, kind: string, extra: Partial<Edge> = {}): Edge {
  const e = EDGE[kind];
  return {
    id: `${source}->${target}`,
    source,
    target,
    type: 'smoothstep',
    pathOptions: { borderRadius: 14 },
    style: { stroke: e.stroke, strokeWidth: e.width, strokeDasharray: e.dash },
    markerEnd: { type: MarkerType.ArrowClosed, color: e.stroke, width: 14, height: 14 },
    className: `is-${kind}`,
    ...extra,
  } as Edge;
}

/** Git-style layout of one tab's navigation tree. Active path is a straight horizontal trunk. */
export function buildTabGraph(s: SessionSnapshot, tabId: TabId, opts: { tone?: GraphTone; highlightBranchId?: string | null; liveEdge?: boolean } = {}) {
  const tone = opts.tone ?? 'live';
  const tab = s.tabs[tabId];
  // Engine states carry the engine's own graph (getNavigationGraph): its nodes, statuses,
  // branch membership and parent edges are used as-is. Layout and styling stay here.
  const engineGraph = s.graphs?.[tabId];
  const entries = engineGraph
    ? engineGraph.nodes.map((n) => s.entries[n.id]).filter((e): e is EntryView => !!e)
    : Object.values(s.entries).filter((e) => e.tabId === tabId);
  if (!tab || !entries.length) return { nodes: [] as EntryNode[], edges: [] as Edge[] };
  const back = new Set(tab.back);
  const fwd = new Set(tab.forward);
  const archivedOf = new Map<EntryId, string>();
  const engineStatus = new Map<EntryId, NodeStatus>();
  if (engineGraph) {
    for (const n of engineGraph.nodes) {
      engineStatus.set(n.id, n.status);
      if (n.branchId) archivedOf.set(n.id, n.branchId);
    }
  } else {
    s.archived.filter((b) => b.tabId === tabId).forEach((b) => b.entries.forEach((id) => archivedOf.set(id, b.id)));
  }
  const status = (id: EntryId): NodeStatus => engineStatus.get(id) ??
    (id === tab.currentEntryId ? 'current' : back.has(id) ? 'back' : fwd.has(id) ? 'forward' : archivedOf.has(id) ? 'archived' : 'history');
  const rank: Record<NodeStatus, number> = { back: 0, current: 0, forward: 1, archived: 2, history: 3, shared: 0, 'side-a': 0, 'side-b': 0 };

  const kids = new Map<EntryId, EntryId[]>();
  const roots: EntryId[] = [];
  for (const e of entries) {
    if (e.parentId && s.entries[e.parentId]) {
      const k = kids.get(e.parentId) ?? [];
      k.push(e.id);
      kids.set(e.parentId, k);
    } else roots.push(e.id);
  }
  kids.forEach((k) => k.sort((a, b) => rank[status(a)] - rank[status(b)] || s.entries[a].createdAtSeq - s.entries[b].createdAtSeq));

  const pos = new Map<EntryId, { x: number; y: number }>();
  let row = 0;
  const place = (id: EntryId, depth: number, guard: Set<EntryId>): number => {
    if (guard.has(id)) return row * ROW;
    guard.add(id);
    const ch = kids.get(id) ?? [];
    let y: number;
    if (!ch.length) y = row++ * ROW;
    else {
      const ys = ch.map((c) => place(c, depth + 1, guard));
      y = ys[0];
    }
    pos.set(id, { x: depth * COL, y });
    return y;
  };
  roots.forEach((r) => place(r, 0, new Set()));

  const nodes: EntryNode[] = entries.map((e) => {
    const st = status(e.id);
    const b = archivedOf.get(e.id);
    return {
      id: e.id,
      type: 'entry',
      position: pos.get(e.id) ?? { x: 0, y: 0 },
      data: {
        entry: e, status: st, tone, root: !e.parentId, branchId: b,
        tag: st === 'current' ? 'CURRENT' : st === 'archived' ? `ARCHIVED ${b}` : st === 'forward' ? 'FORWARD' : !e.parentId ? 'ROOT' : undefined,
        dim: !!opts.highlightBranchId && b !== opts.highlightBranchId && st === 'archived',
      },
    };
  });
  const edgeChildren = engineGraph
    ? engineGraph.edges.map((ed) => s.entries[ed.to]).filter((e): e is EntryView => !!e && !!e.parentId && !!s.entries[e.parentId])
    : entries.filter((e) => e.parentId && s.entries[e.parentId]);
  const edges = edgeChildren
    .map((e) => {
      const st = status(e.id);
      const kind = st === 'back' || st === 'current' ? (tone === 'replay' ? 'active-replay' : 'active')
        : st === 'forward' ? (tone === 'replay' ? 'forward-replay' : 'forward') : st === 'archived' ? 'archived' : 'history';
      const hl = opts.highlightBranchId && archivedOf.get(e.id) === opts.highlightBranchId;
      return edge(e.parentId!, e.id, kind, {
        className: `is-${kind}${hl ? ' is-hl' : ''}${st === 'current' && opts.liveEdge ? ' is-live' : ''}`,
      });
    });
  return { nodes, edges };
}

/** Shared trunk → divergence → two independent paths (A above, B below). */
export function buildComparisonGraph(c: SessionComparison) {
  const nodes: EntryNode[] = [];
  const edges: Edge[] = [];
  const sharedKind: NodeStatus = 'shared';
  c.sharedPath.forEach((id, i) => {
    const e = c.snapshotA.entries[id];
    const isDiv = i === c.sharedPath.length - 1;
    nodes.push({
      id: `s:${id}`, type: 'entry', position: { x: i * COL, y: 0 },
      data: { entry: e, status: sharedKind, tone: 'live', tag: isDiv ? (c.divergenceSeq != null ? `DIVERGES @${c.divergenceSeq}` : 'DIVERGES') : !e.parentId ? 'ROOT' : c.lineage === 'DERIVED' ? 'SHARED' : 'EQUIVALENT' },
    });
    if (i) edges.push(edge(`s:${c.sharedPath[i - 1]}`, `s:${id}`, 'shared'));
  });
  const base = c.sharedPath.length;
  const lastShared = c.sharedPath.length ? `s:${c.sharedPath[c.sharedPath.length - 1]}` : null;
  const side = (path: EntryId[], snap: SessionSnapshot, key: 'a' | 'b') => {
    const cur = snap.tabs[c.tabId]?.currentEntryId;
    path.forEach((id, i) => {
      const e = snap.entries[id];
      if (!e) return;
      nodes.push({
        id: `${key}:${id}`, type: 'entry', position: { x: (base + i) * COL, y: key === 'a' ? -ROW * 1.15 : ROW * 1.15 },
        data: { entry: e, status: key === 'a' ? 'side-a' : 'side-b', tone: 'live', tag: id === cur ? 'CURRENT' : undefined },
      });
      const prev = i ? `${key}:${path[i - 1]}` : lastShared;
      if (prev) edges.push(edge(prev, `${key}:${id}`, key === 'a' ? 'side-a' : 'side-b'));
    });
  };
  side(c.pathA, c.snapshotA, 'a');
  side(c.pathB, c.snapshotB, 'b');
  return { nodes, edges };
}
