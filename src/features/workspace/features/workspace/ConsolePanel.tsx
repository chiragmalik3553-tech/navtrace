import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ScrollText, Terminal } from 'lucide-react';
import { useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { Button, IconButton, OutcomeBadge, Toggle } from '../../components/ui';
import { CommandTag, EventRows } from '../events/EventRows';
import { commandLabel } from '../../engine-bridge/selectors';
import { useUI } from './uiStore';

export function ConsolePanel() {
  const { events } = useWorkspace();
  const { ui, set, go } = useUI();
  const [follow, setFollow] = useState(true);
  const body = useRef<HTMLDivElement>(null);
  const recent = events.slice(-120);
  const last = events[events.length - 1];

  useEffect(() => {
    if (follow && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [events.length, follow, ui.consoleOpen]);

  return (
    <section className={ui.consoleOpen ? 'ntw-console is-open' : 'ntw-console'} aria-label="Event console">
      <header className="ntw-console-head">
        <button type="button" className="ntw-console-title" onClick={() => set({ consoleOpen: !ui.consoleOpen })} aria-expanded={ui.consoleOpen}>
          <Terminal size={13} strokeWidth={1.75} />
          <span>Event console</span>
          <span className="mono dim">{events.length} events</span>
        </button>
        {!ui.consoleOpen && last && (
          <button type="button" className="ntw-console-last" onClick={() => set({ consoleOpen: true })} aria-label="Expand console">
            <span className="mono dim">#{last.seq}</span>
            <CommandTag name={last.command.type} />
            <span className="mono ntw-console-last-arg">{commandLabel(last.command)}</span>
            <OutcomeBadge outcome={last.outcome} />
            {last.reason && <span className="ntw-console-last-why">{last.reason}</span>}
          </button>
        )}
        <div className="ntw-console-actions">
          {ui.consoleOpen && <Toggle checked={follow} onChange={setFollow} label="Live follow" />}
          <Button size="sm" variant="ghost" icon={ScrollText} onClick={() => go('events')}>Open log</Button>
          <IconButton size="sm" icon={ui.consoleOpen ? ChevronDown : ChevronUp} label={ui.consoleOpen ? 'Collapse console (⌘J)' : 'Expand console (⌘J)'} tipSide="left"
            onClick={() => set({ consoleOpen: !ui.consoleOpen })} />
        </div>
      </header>
      {ui.consoleOpen && (
        <div className="ntw-console-body" ref={body}>
          {recent.length ? <EventRows events={recent} compact onSelect={() => go('events')} />
            : <div className="ntw-console-empty">No events yet. Every command you run appears here, in order.</div>}
        </div>
      )}
    </section>
  );
}
