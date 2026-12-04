import { ArrowUpLeft, CircleAlert, CircleCheck, CircleX, Command, HardDrive, LifeBuoy, LoaderCircle } from 'lucide-react';
import { useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import { IconButton, Kbd, cx } from '../../components/ui';
import { useUI } from './uiStore';

export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
      <line x1="9" y1="16" x2="9" y2="9" stroke="#F5F5F7" strokeWidth="1.2" />
      <line x1="9" y1="9" x2="4" y2="3" stroke="#F5F5F7" strokeWidth="1.2" />
      <line x1="9" y1="9" x2="14" y2="3" stroke="#F5F5F7" strokeWidth="1.2" />
      <circle cx="9" cy="16" r="1.8" fill="#F5F5F7" />
      <circle cx="4" cy="3" r="1.8" fill="#7296FF" />
      <circle cx="14" cy="3" r="1.8" fill="#FF6537" />
    </svg>
  );
}

export type Mode = 'Live' | 'Replay' | 'What-if';

export function TopBar({ mode, onExit, saving }: { mode: Mode; onExit: () => void; saving: boolean }) {
  const { session, consistency, events } = useWorkspace();
  const { set, go } = useUI();

  const status = (() => {
    switch (consistency.kind) {
      case 'CONSISTENT': return { tone: 'success', icon: CircleCheck, label: 'Consistent', detail: `Verified after #${events.length}` };
      case 'REJECTED': return { tone: 'danger', icon: CircleX, label: `Rejected #${consistency.seq}`, detail: 'State intact' };
      case 'CORRUPTED': return { tone: 'danger', icon: CircleAlert, label: 'Corruption detected', detail: consistency.detail };
      case 'RECOVERY_AVAILABLE': return { tone: 'warning', icon: LifeBuoy, label: 'Recovery available', detail: consistency.detail };
    }
  })();
  const StatusIcon = status.icon;

  return (
    <header className={cx('ntw-topbar', `is-mode-${mode.toLowerCase().replace('-', '')}`)}>
      <div className="ntw-topbar-left">
        <a className="ntw-brand" href="#overview" onClick={(e) => { e.preventDefault(); go('overview'); }} aria-label="NavTrace workspace overview">
          <BrandMark />
          <span>NavTrace</span>
        </a>
        <span className="ntw-topbar-sep" aria-hidden="true">/</span>
        <button className="ntw-session-chip" type="button" onClick={() => go('sessions')} data-tip="Open saved sessions">
          <span className={cx('ntw-session-dot', session.kind === 'alternative' && 'is-alt')} aria-hidden="true" />
          <span className="ntw-session-name">{session.name}</span>
          <span className="mono dim">{session.kind === 'alternative' ? `fork @${session.forkedAtSeq}` : `rev ${session.revision}`}</span>
        </button>
        <div className={cx('ntw-mode', `is-${mode.toLowerCase().replace('-', '')}`)} role="status" aria-label={`Mode: ${mode}`}>
          {(['Live', 'Replay', 'What-if'] as Mode[]).map((m) => (
            <span key={m} className={cx(m === mode && 'is-on')}>{m}</span>
          ))}
        </div>
      </div>

      <div className="ntw-topbar-right">
        <button type="button" className={cx('ntw-status', `is-${status.tone}`)} onClick={() => go(consistency.kind === 'CONSISTENT' || consistency.kind === 'REJECTED' ? 'events' : 'recovery')}
          data-tip={status.detail} aria-label={`Consistency: ${status.label}. ${status.detail}`}>
          <StatusIcon size={13} strokeWidth={2} />
          <span>{status.label}</span>
        </button>
        <span className={cx('ntw-save', session.dirty || session.unsaved ? 'is-dirty' : 'is-saved')} role="status">
          {saving ? <LoaderCircle size={13} className="ntw-spin" /> : <HardDrive size={13} strokeWidth={1.75} />}
          <span>{saving ? 'Saving…' : session.unsaved ? 'Not saved' : session.dirty ? 'Unsaved changes' : `Saved · rev ${session.revision}`}</span>
        </span>
        <button type="button" className="ntw-cmdk" onClick={() => set({ paletteOpen: true })} aria-label="Open command palette">
          <Command size={13} strokeWidth={1.75} />
          <span>Commands</span>
          <Kbd>⌘K</Kbd>
        </button>
        <IconButton icon={ArrowUpLeft} label="Back to landing page" tipSide="left" onClick={onExit} />
      </div>
    </header>
  );
}
