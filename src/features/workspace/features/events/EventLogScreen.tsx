import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, ScrollText, Search, X } from 'lucide-react';
import { useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { COMMAND_NAMES, type CommandName, type Outcome } from '../../engine-bridge/types';
import { commandLabel } from '../../engine-bridge/selectors';
import { Button, EmptyState, ScreenHeader, Segmented, TextInput, Toggle, cx } from '../../components/ui';
import { EventRows } from './EventRows';

export function EventLogScreen() {
  const { events } = useWorkspace();
  const [cmds, setCmds] = useState<Set<CommandName>>(new Set());
  const [outcome, setOutcome] = useState<'ALL' | Outcome>('ALL');
  const [q, setQ] = useState('');
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => events.filter((e) =>
    (!cmds.size || cmds.has(e.command.type)) &&
    (outcome === 'ALL' || e.outcome === outcome) &&
    (!q || `${commandLabel(e.command)} ${e.reason ?? ''} ${e.tabId ?? ''}`.toLowerCase().includes(q.toLowerCase())),
  ), [events, cmds, outcome, q]);
  const filtering = cmds.size > 0 || outcome !== 'ALL' || !!q;

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [events.length, follow]);

  const toggle = (c: CommandName) => setCmds((s) => {
    const n = new Set(s);
    if (n.has(c)) n.delete(c); else n.add(c);
    return n;
  });

  return (
    <div className="ntw-eventlog">
      <ScreenHeader icon={ScrollText} title="Event Log"
        description="Every attempted command, in order — including no-ops and rejections. Click a row for technical details." />
      <div className="ntw-eventlog-bar">
        <div className="ntw-eventlog-chips" role="group" aria-label="Filter by command">
          {COMMAND_NAMES.map((c) => (
            <button key={c} type="button" className={cx('ntw-fchip', cmds.has(c) && 'is-on')} aria-pressed={cmds.has(c)} onClick={() => toggle(c)}>{c}</button>
          ))}
        </div>
        <Segmented size="sm" label="Filter by outcome" value={outcome} onChange={setOutcome}
          options={[{ value: 'ALL', label: 'All' }, { value: 'APPLIED', label: 'Applied' }, { value: 'NO_OP', label: 'No-op' }, { value: 'REJECTED', label: 'Rejected' }]} />
        <TextInput icon={Search} placeholder="Search URL, tab, reason" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search events" style={{ width: 200 }} />
        {filtering && <Button size="sm" variant="ghost" icon={X} onClick={() => { setCmds(new Set()); setOutcome('ALL'); setQ(''); }}>Clear filters</Button>}
        <Toggle checked={follow} onChange={setFollow} label="Live follow" />
        <span className="ntw-immutable" title="The engine's event log is immutable. Filters only change what is shown."><Lock size={12} />Immutable · {filtering ? `${filtered.length} of ${events.length}` : `${events.length} events`}</span>
      </div>
      <div className="ntw-eventlog-table" ref={box}>
        {filtered.length ? <EventRows events={filtered} /> : (
          <EmptyState icon={ScrollText} title={events.length ? 'No events match these filters' : 'No events recorded yet'}>
            {events.length ? 'Clear filters to see the full log. Filtering never deletes events.' : 'Commands from the simulator, demo and command palette appear here.'}
          </EmptyState>
        )}
      </div>
    </div>
  );
}
