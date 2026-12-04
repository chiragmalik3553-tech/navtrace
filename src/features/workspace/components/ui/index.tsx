import {
  useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode, type InputHTMLAttributes,
} from 'react';
import { CircleAlert, CircleCheck, CircleMinus, CircleX, LoaderCircle, X, type LucideIcon } from 'lucide-react';
import type { CheckResult, Outcome } from '../../engine-bridge/types';
import './ui.css';

const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');
export { cx };

/* ---------- Button ---------- */
type BtnVariant = 'default' | 'primary' | 'ghost' | 'danger' | 'violet' | 'ember';
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 'sm' | 'md';
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
}
export function Button({ variant = 'default', size = 'md', icon: Icon, iconRight: IconR, loading, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx('ntw-btn', `is-${variant}`, `is-${size}`, className)} disabled={disabled || loading} {...rest}>
      {loading ? <LoaderCircle className="ntw-spin" size={14} /> : Icon && <Icon size={14} strokeWidth={1.75} />}
      {children && <span>{children}</span>}
      {IconR && <IconR size={14} strokeWidth={1.75} />}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  tip?: string;
  active?: boolean;
  size?: 'sm' | 'md';
  tipSide?: 'top' | 'bottom' | 'left' | 'right';
}
export function IconButton({ icon: Icon, label, tip, active, size = 'md', tipSide = 'bottom', className, ...rest }: IconButtonProps) {
  return (
    <button type="button" aria-label={label} data-tip={tip ?? label} data-tip-side={tipSide}
      className={cx('ntw-iconbtn', `is-${size}`, active && 'is-active', className)} {...rest}>
      <Icon size={size === 'sm' ? 14 : 16} strokeWidth={1.75} />
    </button>
  );
}

/* ---------- Badges ---------- */
export type Tone = 'neutral' | 'blue' | 'ember' | 'violet' | 'success' | 'warning' | 'danger';
export function Badge({ tone = 'neutral', children, icon: Icon, className, title }: { tone?: Tone; children: ReactNode; icon?: LucideIcon; className?: string; title?: string }) {
  return (
    <span className={cx('ntw-badge', `is-${tone}`, className)} title={title}>
      {Icon && <Icon size={11} strokeWidth={2} />}
      {children}
    </span>
  );
}

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  if (outcome === 'APPLIED') return <Badge tone="success" icon={CircleCheck}>Applied</Badge>;
  if (outcome === 'NO_OP') return <Badge tone="neutral" icon={CircleMinus}>No-op</Badge>;
  return <Badge tone="danger" icon={CircleX}>Rejected</Badge>;
}

export function CheckMark({ result, label }: { result: CheckResult; label?: string }) {
  const Icon = result === 'PASS' ? CircleCheck : result === 'FAIL' ? CircleAlert : CircleMinus;
  return (
    <span className={cx('ntw-check', `is-${result.toLowerCase()}`)} title={label ? `${label}: ${result}` : result}>
      <Icon size={13} strokeWidth={2} />
      <span className="mono">{result}</span>
    </span>
  );
}

/* ---------- Panel ---------- */
export function Panel({ title, meta, actions, children, className, bodyClassName, icon: Icon, tone }: {
  title?: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; icon?: LucideIcon; tone?: 'violet' | 'danger';
}) {
  return (
    <section className={cx('ntw-panel', tone && `is-${tone}`, className)}>
      {(title || actions) && (
        <header className="ntw-panel-head">
          <div className="ntw-panel-title">
            {Icon && <Icon size={14} strokeWidth={1.75} />}
            <h3>{title}</h3>
            {meta && <span className="ntw-panel-meta mono">{meta}</span>}
          </div>
          {actions && <div className="ntw-panel-actions">{actions}</div>}
        </header>
      )}
      <div className={cx('ntw-panel-body', bodyClassName)}>{children}</div>
    </section>
  );
}

/* ---------- Screen header ---------- */
export function ScreenHeader({ title, description, actions, icon: Icon }: { title: string; description?: ReactNode; actions?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="ntw-screen-head">
      <div className="ntw-screen-head-text">
        <h1>{Icon && <Icon size={16} strokeWidth={1.75} />}{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="ntw-screen-head-actions">{actions}</div>}
    </div>
  );
}

/* ---------- Segmented ---------- */
export function Segmented<T extends string>({ value, options, onChange, label, size = 'md' }: {
  value: T; options: Array<{ value: T; label: ReactNode; title?: string }>; onChange: (v: T) => void; label: string; size?: 'sm' | 'md';
}) {
  return (
    <div className={cx('ntw-seg', `is-${size}`)} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title}
          className={cx(o.value === value && 'is-on')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- Toggle ---------- */
export function Toggle({ checked, onChange, label, hideLabel }: { checked: boolean; onChange: (v: boolean) => void; label: string; hideLabel?: boolean }) {
  return (
    <label className="ntw-toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="ntw-toggle-track" aria-hidden="true"><span /></span>
      <span className={hideLabel ? 'sr-only' : undefined}>{label}</span>
    </label>
  );
}

/* ---------- Input ---------- */
export function TextInput({ icon: Icon, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: LucideIcon }) {
  return (
    <div className={cx('ntw-input', className)}>
      {Icon && <Icon size={14} strokeWidth={1.75} />}
      <input {...rest} />
    </div>
  );
}

/* ---------- Kbd ---------- */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ntw-kbd">{children}</kbd>;
}

/* ---------- Empty / Loading ---------- */
export function EmptyState({ icon: Icon, title, children, actions }: { icon: LucideIcon; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ntw-empty">
      <div className="ntw-empty-icon"><Icon size={18} strokeWidth={1.5} /></div>
      <h4>{title}</h4>
      {children && <p>{children}</p>}
      {actions && <div className="ntw-empty-actions">{actions}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="ntw-spinner" role="status">
      <LoaderCircle className="ntw-spin" size={14} />
      {label && <span>{label}</span>}
    </span>
  );
}

/* ---------- Banner ---------- */
export function Banner({ tone, icon: Icon, title, children, actions, onClose }: {
  tone: Tone; icon: LucideIcon; title: string; children?: ReactNode; actions?: ReactNode; onClose?: () => void;
}) {
  return (
    <div className={cx('ntw-banner', `is-${tone}`)} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon size={16} strokeWidth={1.75} />
      <div className="ntw-banner-text"><strong>{title}</strong>{children && <span>{children}</span>}</div>
      {actions && <div className="ntw-banner-actions">{actions}</div>}
      {onClose && <IconButton icon={X} label="Dismiss" size="sm" onClick={onClose} />}
    </div>
  );
}

/* ---------- Dialog ---------- */
export function Dialog({ open, title, children, actions, onClose, tone }: {
  open: boolean; title: string; children: ReactNode; actions: ReactNode; onClose: () => void; tone?: 'danger';
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('button, input, [tabindex]');
    first?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); prev?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="ntw-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={cx('ntw-dialog', tone && `is-${tone}`)} role="dialog" aria-modal="true" aria-labelledby={id}>
        <h2 id={id}>{title}</h2>
        <div className="ntw-dialog-body">{children}</div>
        <div className="ntw-dialog-actions">{actions}</div>
      </div>
    </div>
  );
}

/* ---------- Key/value list ---------- */
export function KV({ rows }: { rows: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="ntw-kv">
      {rows.map(([k, v], i) => (
        <div key={i}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/* ---------- Entry chip ---------- */
export function EntryChip({ id, title, tone = 'neutral', top, ghost, onClick, className }: {
  id: string; title?: string; tone?: Tone; top?: boolean; ghost?: boolean; onClick?: () => void; className?: string;
}) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag type={onClick ? 'button' : undefined} onClick={onClick} className={cx('ntw-echip', `is-${tone}`, ghost && 'is-ghost', className)} title={title}>
      <span className="mono ntw-echip-id">{id}</span>
      {title && <span className="ntw-echip-title">{title}</span>}
      {top && <span className="ntw-echip-top mono">TOP</span>}
    </Tag>
  );
}
