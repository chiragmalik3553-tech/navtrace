import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { CommandResult } from '../../engine-bridge/types';
import { commandLabel } from '../../engine-bridge/selectors';
import { CheckMark, KV, OutcomeBadge, Panel, cx } from '../../components/ui';
import { CommandTag } from '../events/EventRows';

const EXPLAIN = {
  APPLIED: 'State changed and passed structural and transition validation.',
  NO_OP: 'A valid command with nothing to change. State is untouched.',
  REJECTED: 'Refused before any mutation. A rejected command does not mean the state is corrupted — it is intact.',
};

export function CommandResultCard({ result }: { result: CommandResult | null }) {
  const e = result?.event;
  return (
    <Panel icon={ShieldCheck} title="Live validation" meta={e ? `#${e.seq}` : undefined} className={cx('ntw-result', e && `is-${e.outcome.toLowerCase()}`)}>
      {!e ? (
        <p className="muted ntw-result-empty">Run any command. Its outcome and validation results appear here.</p>
      ) : (
        <div className="ntw-result-body" key={e.seq}>
          <div className="ntw-result-cmd">
            <CommandTag name={e.command.type} />
            <span className="mono ntw-result-arg">{commandLabel(e.command)}</span>
          </div>
          <div className="ntw-result-outcome">
            <OutcomeBadge outcome={e.outcome} />
            <span className="muted">{EXPLAIN[e.outcome]}</span>
          </div>
          <KV rows={[
            ['Structural', <CheckMark result={e.structural} />],
            ['Transition', <CheckMark result={e.transition} />],
            ...(e.reason ? [['Reason', <span className={e.outcome === 'REJECTED' ? 'ntw-reason is-bad' : 'ntw-reason'}>{e.reason}</span>] as [string, ReactNode]] : []),
            ...(e.archivedBranchId ? [['Archived', <span className="mono ntw-ember-text">{e.archivedBranchId}</span>] as [string, ReactNode]] : []),
            ['Digest', <span className="mono">{e.digestBefore} → {e.digestAfter === e.digestBefore ? <span className="dim">unchanged</span> : e.digestAfter}</span>],
          ]} />
        </div>
      )}
    </Panel>
  );
}
