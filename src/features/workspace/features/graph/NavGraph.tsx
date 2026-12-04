import { memo, useEffect, useMemo } from 'react';
import {
  Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { displayUrl } from '../../engine-bridge/selectors';
import { cx } from '../../components/ui';
import type { EntryNode } from './layout';
import './graph.css';

const EntryNodeView = memo(function EntryNodeView({ data, selected }: NodeProps<EntryNode>) {
  const { entry, status, tone, tag, dim } = data;
  return (
    <div className={cx('ntw-gnode', `is-${status}`, `tone-${tone}`, selected && 'is-selected', dim && 'is-dim')}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="ntw-gnode-top">
        <span className="mono ntw-gnode-id">{entry.id}</span>
        {tag && <span className="mono ntw-gnode-tag">{tag}</span>}
      </div>
      <div className="ntw-gnode-title">{entry.title}</div>
      <div className="mono ntw-gnode-url">{displayUrl(entry.url)}</div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

const nodeTypes = { entry: EntryNodeView };

function AutoFit({ fitKey }: { fitKey: string }) {
  const rf = useReactFlow();
  useEffect(() => {
    const t = setTimeout(() => { void rf.fitView({ padding: 0.22, duration: 220, maxZoom: 1.15 }); }, 30);
    return () => clearTimeout(t);
  }, [fitKey, rf]);
  return null;
}

export interface NavGraphProps {
  nodes: EntryNode[];
  edges: Edge[];
  selectedId?: string | null;
  onSelect?: (nodeId: string | null) => void;
  /** 'preview' = static thumbnail (no pan/zoom/controls). */
  variant?: 'full' | 'preview';
  /** Change to trigger fit-to-view (e.g. tab id + node count). */
  fitKey?: string;
  ariaLabel: string;
  className?: string;
}

/** React Flow canvas with NavTrace node styling. Pan, zoom, fit-to-view and node selection. */
export function NavGraph(props: NavGraphProps) {
  return (
    <ReactFlowProvider>
      <NavGraphInner {...props} />
    </ReactFlowProvider>
  );
}

function NavGraphInner({ nodes, edges, selectedId, onSelect, variant = 'full', fitKey, ariaLabel, className }: NavGraphProps) {
  const full = variant === 'full';
  const withSel = useMemo(() => nodes.map((n) => ({ ...n, selected: n.id === selectedId })), [nodes, selectedId]);
  return (
    <div className={cx('ntw-graph', `is-${variant}`, className)} role="figure" aria-label={ariaLabel}>
      <ReactFlow
        nodes={withSel}
        edges={edges}
        nodeTypes={nodeTypes}
        forceColorMode="dark"
        fitView
        fitViewOptions={{ padding: 0.22, maxZoom: 1.15 }}
        minZoom={0.25}
        maxZoom={1.8}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={full}
        panOnDrag={full}
        zoomOnScroll={full}
        zoomOnPinch={full}
        zoomOnDoubleClick={false}
        preventScrolling={full}
        onNodeClick={full && onSelect ? (_, n) => onSelect(n.id) : undefined}
        onPaneClick={full && onSelect ? () => onSelect(null) : undefined}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#24242D" />
        {full && <Controls showInteractive={false} position="bottom-right" />}
        <AutoFit fitKey={fitKey ?? String(nodes.length)} />
      </ReactFlow>
    </div>
  );
}
