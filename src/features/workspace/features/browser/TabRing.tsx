import { useId, type KeyboardEvent } from 'react';
import { RefreshCcw } from 'lucide-react';
import type { CommandName, SessionSnapshot, TabId } from '../../engine-bridge/types';
import { Panel, cx } from '../../components/ui';

const W = 300;
const H = 236;
const CX = W / 2;
const CY = H / 2 - 2;

/** Circular doubly linked tab list. Outer arcs = next, inner dashed arcs = prev. Click a node to SWITCH_TAB. */
export function TabRing({ snapshot, hoveredTabId, onHover, onSwitch, lastCommand, marks, readOnly, title = 'Circular tab list' }: {
  snapshot: SessionSnapshot;
  hoveredTabId?: TabId | null;
  onHover?: (t: TabId | null) => void;
  onSwitch?: (t: TabId) => void;
  lastCommand?: CommandName;
  marks?: { tabs?: TabId[]; links?: Array<[TabId, TabId]>; activeMissing?: boolean };
  readOnly?: boolean;
  title?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const ring = snapshot.ring;
  const n = ring.length;
  const R = n <= 1 ? 0 : n === 2 ? 64 : Math.min(88, 44 + n * 9);
  const nodeR = n > 8 ? 13 : 18;
  const ang = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1);
  const pt = (r: number, a: number) => [CX + r * Math.cos(a), CY + r * Math.sin(a)] as const;
  const activeIdx = ring.indexOf(snapshot.activeTabId);
  const [ax, ay] = activeIdx >= 0 ? pt(R, ang(activeIdx)) : [CX, CY];
  const brokenNext = new Set((marks?.links ?? []).map(([a]) => a));

  const arc = (i: number, r: number, forward: boolean) => {
    const a0 = ang(i);
    const a1 = ang(i + 1);
    const trim = (nodeR + 5) / r;
    const s = forward ? a0 + trim : a1 - trim;
    const e = forward ? a1 - trim : a0 + trim;
    const [x0, y0] = pt(r, s);
    const [x1, y1] = pt(r, e);
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 0 ${forward ? 1 : 0} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };

  const key = (t: TabId) => (e: KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && onSwitch) { e.preventDefault(); onSwitch(t); } };

  return (
    <Panel icon={RefreshCcw} title={title} meta="traversal O(1)" className="ntw-ringpanel">
      <svg viewBox={`0 0 ${W} ${H}`} className="ntw-ring" role="group" aria-label={`Circular tab list with ${n} tabs`}>
        <defs>
          <marker id={`${uid}n`} viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0.5 L7.5,4 L0,7.5 z" fill="#7296FF" />
          </marker>
          <marker id={`${uid}p`} viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0.5 L7.5,4 L0,7.5 z" fill="#5A5A68" />
          </marker>
          <marker id={`${uid}x`} viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0.5 L7.5,4 L0,7.5 z" fill="#E5534B" />
          </marker>
        </defs>

        {n === 0 && <text x={CX} y={CY} textAnchor="middle" className="ntw-ring-broken">ring is empty</text>}

        {n === 1 && (
          <>
            <path d={`M${CX - 9},${CY - nodeR - 1} C${CX - 30},${CY - nodeR - 44} ${CX + 30},${CY - nodeR - 44} ${CX + 9},${CY - nodeR - 1}`}
              className="ntw-ring-next" markerEnd={`url(#${uid}n)`} />
            <text x={CX} y={CY + nodeR + 22} textAnchor="middle" className="ntw-ring-note">next = prev = self</text>
          </>
        )}

        {n > 1 && ring.map((t, i) => (
          <g key={`arc-${t}`}>
            <path d={arc(i, R + 10, true)} markerEnd={`url(#${brokenNext.has(t) ? `${uid}x` : `${uid}n`})`}
              className={cx('ntw-ring-next', i === activeIdx && 'is-from-active', brokenNext.has(t) && 'is-broken')} />
            <path d={arc(i, R - 10, false)} markerEnd={`url(#${uid}p)`} className="ntw-ring-prev" />
          </g>
        ))}

        {activeIdx >= 0 && (
          <g className="ntw-ring-cursor" style={{ transform: `translate(${ax}px, ${ay}px)` }}>
            <circle r={nodeR + 6} />
          </g>
        )}

        {ring.map((t, i) => {
          const [x, y] = n === 1 ? [CX, CY] : pt(R, ang(i));
          const on = t === snapshot.activeTabId;
          const bad = marks?.tabs?.includes(t);
          const e = snapshot.tabs[t] && snapshot.entries[snapshot.tabs[t].currentEntryId];
          const a = ang(i);
          const [lx, ly] = pt(R + nodeR + 26, a);
          const anchor = Math.cos(a) > 0.3 ? 'start' : Math.cos(a) < -0.3 ? 'end' : 'middle';
          return (
            <g key={t} className={cx('ntw-ring-node', on && 'is-on', hoveredTabId === t && 'is-hover', bad && 'is-bad', readOnly && 'is-ro')}
              transform={`translate(${x}, ${y})`} role={readOnly ? undefined : 'button'} tabIndex={readOnly ? undefined : 0}
              aria-label={`${t}${on ? ', active' : ''}. ${e?.title ?? ''}`} aria-pressed={readOnly ? undefined : on}
              onClick={() => onSwitch?.(t)} onKeyDown={key(t)} onMouseEnter={() => onHover?.(t)} onMouseLeave={() => onHover?.(null)}>
              <circle r={nodeR} />
              <text textAnchor="middle" dy="0.35em" className="mono">{t}</text>
              {n > 1 && n <= 6 && (
                <text x={lx - x} y={ly - y} textAnchor={anchor} dy="0.35em" className="ntw-ring-label">
                  {(e?.title ?? '').slice(0, 14)}{(e?.title?.length ?? 0) > 14 ? '…' : ''}
                </text>
              )}
            </g>
          );
        })}
        {marks?.activeMissing && <text x={CX} y={H - 6} textAnchor="middle" className="ntw-ring-broken">active → {snapshot.activeTabId} (missing)</text>}
      </svg>
      <div className="ntw-ring-foot">
        <span className="mono ntw-ring-order">{n ? `${ring.join(' ⇄ ')} ⇄ ↺ ${ring[0]}` : '—'}</span>
        <span className="ntw-ring-legend">
          <span><i className="is-next" />next</span>
          <span><i className="is-prev" />prev</span>
          <span><i className="is-active" />active</span>
          {lastCommand && ['NEXT_TAB', 'PREVIOUS_TAB', 'SWITCH_TAB'].includes(lastCommand) && <span className="mono dim">{lastCommand}</span>}
        </span>
      </div>
    </Panel>
  );
}
