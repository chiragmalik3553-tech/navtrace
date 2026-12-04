import { ChevronRight, Layers } from 'lucide-react';
import type { CommandResult, SessionSnapshot } from '../../engine-bridge/types';
import { activeTab, displayUrl } from '../../engine-bridge/selectors';
import { EntryChip, Panel, cx } from '../../components/ui';

/** BACK STACK → CURRENT → FORWARD STACK, with push/pop/archive animations keyed on entry ids. */
export function StackLanes({ snapshot, lastResult, onBack, onForward, compact }: {
  snapshot: SessionSnapshot; lastResult?: CommandResult | null; onBack?: () => void; onForward?: () => void; compact?: boolean;
}) {
  const tab = activeTab(snapshot);
  if (!tab) return null;
  const cur = snapshot.entries[tab.currentEntryId];
  const fwdTopFirst = [...tab.forward].reverse();
  const ev = lastResult?.event;
  const dir = ev?.command.type === 'BACK' ? 'back' : ev?.command.type === 'FORWARD' ? 'forward' : 'visit';
  const archived = ev?.archivedBranchId && ev.command.type === 'VISIT' ? snapshot.archived.find((b) => b.id === ev.archivedBranchId) : undefined;
  const title = (id: string) => snapshot.entries[id]?.title ?? 'missing';

  return (
    <Panel icon={Layers} title="Navigation stacks" meta={`${tab.id} · push / pop O(1) amortized`} className={cx('ntw-stacks', compact && 'is-compact')}>
      <div className="ntw-lanes">
        <div className="ntw-lane is-back">
          <div className="ntw-lane-label"><span>Back stack</span><span className="dim">bottom → top</span></div>
          <div className="ntw-lane-items is-back">
            {tab.back.length === 0 && <span className="ntw-lane-empty">empty</span>}
            {tab.back.map((id, i) => (
              <EntryChip key={id} id={id} title={title(id)} tone="blue" top={i === tab.back.length - 1}
                className="ntw-chip-in" onClick={i === tab.back.length - 1 ? onBack : undefined} />
            ))}
          </div>
        </div>

        <ChevronRight className="ntw-lane-arrow" size={16} />

        <div className={cx('ntw-current', `is-${dir}`)} key={cur?.id}>
          <span className="ntw-current-label mono">CURRENT</span>
          <span className="ntw-current-id mono">{cur?.id}</span>
          <span className="ntw-current-title">{cur?.title}</span>
          {!compact && <span className="ntw-current-url mono">{cur ? displayUrl(cur.url) : ''}</span>}
        </div>

        <ChevronRight className="ntw-lane-arrow" size={16} />

        <div className="ntw-lane is-fwd">
          <div className="ntw-lane-label"><span>Forward stack</span><span className="dim">top → bottom</span></div>
          <div className="ntw-lane-items">
            {fwdTopFirst.length === 0 && !archived && <span className="ntw-lane-empty">empty</span>}
            {fwdTopFirst.map((id, i) => (
              <EntryChip key={id} id={id} title={title(id)} tone="blue" top={i === 0} className="ntw-chip-in is-fwd"
                onClick={i === 0 ? onForward : undefined} />
            ))}
            {archived && (
              <div className="ntw-archive-ghost" key={`ghost-${ev!.seq}`} aria-live="polite">
                {archived.entries.map((id) => <EntryChip key={id} id={id} title={title(id)} tone="ember" />)}
                <span className="ntw-archive-label mono">→ archived as {archived.id}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}
