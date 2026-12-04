import { Fragment, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { EventView } from '../../engine-bridge/types';
import { commandLabel, pad } from '../../engine-bridge/selectors';
import { CheckMark, OutcomeBadge, cx } from '../../components/ui';
import './events.css';

export function CommandTag({ name }: { name: string }) {
  return <span className={cx('ntw-cmd', `is-${name.toLowerCase()}`)}>{name}</span>;
}

/** Shared event table used by the Event Log screen and the bottom console. */
export function EventRows({ events, compact, highlightSeq, onSelect }: {
  events: EventView[]; compact?: boolean; highlightSeq?: number | null; onSelect?: (seq: number) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <table className={cx('ntw-evtable', compact && 'is-compact')}>
      <thead>
        <tr>
          <th className="c-seq">#</th>
          <th className="c-cmd">Command</th>
          <th className="c-tab">Tab</th>
          <th className="c-arg">Arguments</th>
          <th className="c-out">Outcome</th>
          {!compact && <th className="c-chk">Structural</th>}
          {!compact && <th className="c-chk">Transition</th>}
          <th className="c-why">Reason</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => {
          const isOpen = open === e.seq;
          return (
            <Fragment key={e.seq}>
              <tr className={cx(`is-${e.outcome.toLowerCase()}`, highlightSeq === e.seq && 'is-hl', isOpen && 'is-open')}
                onClick={() => { if (onSelect) onSelect(e.seq); else setOpen(isOpen ? null : e.seq); }}>
                <td className="c-seq mono tnum">
                  {!compact && !onSelect && <ChevronRight size={12} className="ntw-ev-caret" />}
                  {pad(e.seq, 3)}
                </td>
                <td className="c-cmd"><CommandTag name={e.command.type} /></td>
                <td className="c-tab mono">{e.tabId ?? '—'}</td>
                <td className="c-arg mono" title={commandLabel(e.command)}>{commandLabel(e.command) || <span className="dim">—</span>}</td>
                <td className="c-out"><OutcomeBadge outcome={e.outcome} /></td>
                {!compact && <td className="c-chk"><CheckMark result={e.structural} label="Structural" /></td>}
                {!compact && <td className="c-chk"><CheckMark result={e.transition} label="Transition" /></td>}
                <td className="c-why">
                  {e.reason ?? (e.archivedBranchId ? <span className="ntw-ev-note is-ember">archived {e.archivedBranchId}</span> : e.restoredBranchId ? <span className="ntw-ev-note is-blue">restored {e.restoredBranchId}</span> : <span className="dim">—</span>)}
                </td>
              </tr>
              {isOpen && !compact && (
                <tr className="ntw-ev-detail">
                  <td colSpan={8}>
                    <div className="ntw-ev-detail-grid">
                      <div><span className="dim">Digest before</span><span className="mono">{e.digestBefore}</span></div>
                      <div><span className="dim">Digest after</span><span className="mono">{e.digestAfter}{e.digestAfter === e.digestBefore && <span className="dim"> (unchanged)</span>}</span></div>
                      <div><span className="dim">Archived branch</span><span className="mono">{e.archivedBranchId ?? '—'}</span></div>
                      <div><span className="dim">Restored branch</span><span className="mono">{e.restoredBranchId ?? '—'}</span></div>
                      <pre className="mono">{JSON.stringify(e.command, null, 2)}</pre>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
