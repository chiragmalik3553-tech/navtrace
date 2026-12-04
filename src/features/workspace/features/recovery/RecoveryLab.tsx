import { useEffect, useState } from 'react';
import {
  ArrowRight, Check, CircleAlert, CircleCheck, CircleX, Download, FlaskConical, LifeBuoy, ShieldCheck, TriangleAlert, Unlink, type LucideIcon,
} from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { CorruptionMarks, RecoveryStatus, SessionSnapshot } from '../../engine-bridge/types';
import { Badge, Banner, Button, CheckMark, EmptyState, EntryChip, KV, Panel, ScreenHeader, Spinner, cx, type Tone } from '../../components/ui';
import { TabRing } from '../browser/TabRing';
import { useUI } from '../workspace/uiStore';
import './recovery.css';

const STATUS: Record<RecoveryStatus, { tone: Tone; label: string; icon: LucideIcon }> = {
  HEALTHY: { tone: 'success', label: 'HEALTHY', icon: CircleCheck },
  FULLY_RECOVERED: { tone: 'success', label: 'FULLY_RECOVERED', icon: ShieldCheck },
  PARTIAL_RECOVERY_AVAILABLE: { tone: 'warning', label: 'PARTIAL_RECOVERY_AVAILABLE', icon: TriangleAlert },
  UNRECOVERABLE: { tone: 'danger', label: 'UNRECOVERABLE', icon: CircleX },
};

const RUN_STEPS = ['Cloning session into an isolated copy', 'Injecting the selected fault', 'Validating structure', 'Replaying the event log', 'Comparing digests'];

export function RecoveryLab() {
  const adapter = useAdapter();
  const { session, snapshot } = useWorkspace();
  const { ui, set, toast } = useUI();
  const scenarios = adapter.listScenarios();
  const selected = ui.recovery.scenarioId ?? scenarios[1]?.id ?? scenarios[0].id;
  const sel = scenarios.some((s) => s.id === selected) ? selected : scenarios[0].id;
  const storedRun = sel.startsWith('stored:');
  const run = ui.recovery.run;
  const running = ui.recovery.running;
  const [tick, setTick] = useState(0);
  const [ack, setAck] = useState(false);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    if (!running) return;
    setTick(0);
    const t = setInterval(() => setTick((x) => Math.min(RUN_STEPS.length - 1, x + 1)), 180);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => setAck(false), [run?.runId]);

  const start = async () => {
    set((s) => ({ recovery: { ...s.recovery, scenarioId: sel, running: true, run: null } }));
    try {
      const r = await adapter.runScenario(sel);
      set((s) => ({ recovery: { ...s.recovery, running: false, run: r } }));
    } catch (e) {
      set((s) => ({ recovery: { ...s.recovery, running: false, run: null } }));
      toast(`Scenario not run: ${(e as Error).message}`, 'danger');
    }
  };
  const approve = async () => {
    if (!run) return;
    setApproving(true);
    try {
      const r = await adapter.approvePartialRecovery(run.runId);
      set((s) => ({ recovery: { ...s.recovery, run: r } }));
      toast(r.scenarioId.startsWith('stored:') ? `Saved the verified prefix #${r.lastVerifiedSeq} as a new session` : `Demo copy continued from verified prefix #${r.lastVerifiedSeq}`, 'warning');
    } catch (e) {
      toast(`Not applied: ${(e as Error).message}`, 'danger');
    } finally {
      setApproving(false);
    }
  };
  const exportReport = () => {
    if (!run) return;
    const blob = new Blob([JSON.stringify({ ...run, damaged: undefined, recovered: undefined }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `navtrace-diagnosis-${run.scenarioId}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const stage = !run ? 0 : run.status === 'HEALTHY' ? 0 : 2;
  const st = run ? STATUS[run.status] : null;

  return (
    <div className="ntw-recovery">
      <ScreenHeader icon={LifeBuoy} title="Recovery Lab"
        description="Inject a controlled fault into a copy of this session and watch NavTrace detect it and rebuild a verified state from the event history." />

      <div className="ntw-rc-protect">
        <Banner tone="blue" icon={ShieldCheck} title={storedRun ? 'Diagnosing a saved record as stored. No fault is injected.' : `Scenarios run on an isolated demonstration copy of “${session.name}”.`}>
          Your live session is never modified. Nothing is discarded without explicit approval.
        </Banner>
      </div>

      <div className="ntw-rc-grid">
        <Panel title="Corruption scenarios" icon={FlaskConical} bodyClassName="ntw-rc-scenarios">
          <div role="radiogroup" aria-label="Corruption scenario">
            {scenarios.map((s) => (
              <button key={s.id} type="button" role="radio" aria-checked={s.id === sel} className={cx('ntw-scenario', s.id === sel && 'is-on')}
                onClick={() => set((u) => ({ recovery: { ...u.recovery, scenarioId: s.id } }))} disabled={running}>
                <span className="ntw-scenario-radio" aria-hidden="true" />
                <span className="ntw-scenario-text">
                  <span className="ntw-scenario-name">{s.name}</span>
                  <span className="ntw-scenario-desc">{s.description}</span>
                </span>
                <span className="mono ntw-scenario-target">{s.target}</span>
              </button>
            ))}
          </div>
          <Button variant="primary" icon={FlaskConical} onClick={start} loading={running} className="ntw-rc-run">Run on demo copy</Button>
        </Panel>

        <div className="ntw-rc-main">
          <ol className="ntw-stepper" aria-label="Recovery stages">
            {[
              { label: 'Healthy state', sub: 'copy verified' },
              { label: 'Inconsistency detected', sub: run?.inconsistency ? 'fault located' : 'waiting' },
              { label: run?.status === 'UNRECOVERABLE' ? 'Not recoverable' : run?.status === 'PARTIAL_RECOVERY_AVAILABLE' ? (run.approved ? 'Partial recovery applied' : 'Awaiting approval') : 'Verified recovery', sub: run ? run.status : '—' },
            ].map((s, i) => {
              const state = !run || running ? (i === 0 ? 'done' : 'idle')
                : run.status === 'HEALTHY' ? (i === 0 ? 'done' : 'idle')
                  : i < 2 ? (i === 1 ? 'fail' : 'done')
                    : run.status === 'UNRECOVERABLE' ? 'fail' : run.status === 'PARTIAL_RECOVERY_AVAILABLE' && !run.approved ? 'warn' : 'done';
              return (
                <li key={i} className={cx('ntw-step', `is-${state}`, stage === i && 'is-current')}>
                  <span className="ntw-step-dot">{state === 'done' ? <Check size={12} strokeWidth={2.5} /> : state === 'fail' ? <CircleX size={12} /> : state === 'warn' ? <TriangleAlert size={11} /> : i + 1}</span>
                  <span className="ntw-step-text"><span>{s.label}</span><span className="mono">{s.sub}</span></span>
                  {i < 2 && <ArrowRight size={14} className="ntw-step-arrow" />}
                </li>
              );
            })}
          </ol>

          {running ? (
            <Panel className="ntw-rc-running">
              <ul className="ntw-rc-progress">
                {RUN_STEPS.map((s, i) => (
                  <li key={s} className={cx(i < tick && 'is-done', i === tick && 'is-on')}>
                    {i < tick ? <Check size={13} /> : i === tick ? <Spinner /> : <span className="ntw-rc-dot" />}
                    <span>{s}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : !run ? (
            <Panel><EmptyState icon={FlaskConical} title="Pick a scenario and run it">
              Each run clones the current session, applies one fault, then runs the same verification and recovery the engine uses on load.
            </EmptyState></Panel>
          ) : (
            <div className="ntw-rc-compare">
              <StateView title="Damaged copy" tone="danger" snapshot={displaySnapshot(run.damaged, snapshot)} marks={run.marks} />
              {run.recovered ? (
                <StateView title={run.status === 'PARTIAL_RECOVERY_AVAILABLE' ? `Verified prefix · #${run.lastVerifiedSeq}` : run.status === 'HEALTHY' ? 'Copy (unchanged)' : 'Recovered state'}
                  tone={run.status === 'PARTIAL_RECOVERY_AVAILABLE' ? 'warning' : 'success'} snapshot={run.recovered} />
              ) : (
                <Panel title="Recovered state" className="ntw-rc-none">
                  <EmptyState icon={Unlink} title="No verified state to rebuild">
                    The log cannot be verified from its first event, so NavTrace will not present a repaired session.
                  </EmptyState>
                </Panel>
              )}
            </div>
          )}
        </div>

        <Panel title="Diagnosis" icon={CircleAlert} className="ntw-rc-diag" tone={run?.status === 'UNRECOVERABLE' ? 'danger' : undefined}>
          {!run || running ? <p className="muted" style={{ fontSize: 12.5 }}>{running ? 'Running verification…' : 'Results appear here after a run.'}</p> : (
            <>
              <div className="ntw-rc-status">{st && <Badge tone={st.tone} icon={st.icon}>{st.label}</Badge>}</div>
              <KV rows={[
                ['Detected', run.inconsistency ?? <span className="dim">No inconsistency</span>],
                ['First failing event', run.firstFailingSeq != null ? <span className="mono">#{run.firstFailingSeq}</span> : <span className="dim">— log verifies</span>],
                ['Last verified', <span className="mono">#{run.lastVerifiedSeq} of {run.totalEvents}</span>],
                ['Proposal', run.proposal],
                ['History loss', run.potentialLossEvents ? <span className="ntw-loss">{run.potentialLossEvents} events (#{run.lastVerifiedSeq + 1}–#{run.totalEvents})</span> : <span className="ntw-noloss">None</span>],
              ]} />
              <div className="ntw-rc-checks">
                {run.checks.map((c) => (
                  <div key={c.id} className={cx('ntw-rc-check', c.result === 'FAIL' && 'is-fail')}>
                    <CheckMark result={c.result} />
                    <span>{c.label}</span>
                    <span className="mono dim">{c.detail}</span>
                  </div>
                ))}
              </div>

              {run.status === 'PARTIAL_RECOVERY_AVAILABLE' && !run.approved && (
                <div className="ntw-rc-approve">
                  <label className="ntw-ack">
                    <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                    <span>I understand events #{run.lastVerifiedSeq + 1}–#{run.totalEvents} will not be carried forward {run.scenarioId.startsWith('stored:') ? 'in the new recovered session (the damaged record is kept)' : 'in the demo copy'}.</span>
                  </label>
                  <Button variant="primary" disabled={!ack} loading={approving} onClick={approve}>Approve partial recovery</Button>
                </div>
              )}
              {run.status === 'PARTIAL_RECOVERY_AVAILABLE' && run.approved && (
                <Banner tone="warning" icon={TriangleAlert} title={run.scenarioId.startsWith('stored:') ? 'Partial recovery saved as a new session' : 'Partial recovery applied to the demo copy'}>
                  Continued from #{run.lastVerifiedSeq}. {run.scenarioId.startsWith('stored:') ? 'The damaged record was not changed.' : 'The live session was not touched.'}
                </Banner>
              )}
              {run.status === 'FULLY_RECOVERED' && (
                <Banner tone="success" icon={ShieldCheck} title="Verified history reconstructs the damaged snapshot">No recorded events were lost.</Banner>
              )}
              {run.status === 'UNRECOVERABLE' && (
                <div className="ntw-rc-approve">
                  <Banner tone="danger" icon={CircleX} title="Not repaired">Nothing was applied. The damaged copy is preserved for inspection.</Banner>
                  <Button icon={Download} onClick={exportReport}>Export diagnostic report</Button>
                </div>
              )}
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** Show tabs that fell out of a broken ring in their original positions, so the break is visible. */
function displaySnapshot(d: SessionSnapshot, live: SessionSnapshot): SessionSnapshot {
  const order = live.ring.filter((t) => d.tabs[t]);
  return order.length > d.ring.length ? { ...d, ring: order } : d;
}

function StateView({ title, tone, snapshot, marks }: { title: string; tone: 'danger' | 'success' | 'warning'; snapshot: SessionSnapshot; marks?: CorruptionMarks }) {
  const tab = snapshot.tabs[snapshot.activeTabId] ?? Object.values(snapshot.tabs)[0];
  const bad = new Set(marks?.entries ?? []);
  const exists = (id: string) => !!snapshot.entries[id];
  const chip = (id: string, top?: boolean) => (
    <EntryChip key={id} id={id} title={exists(id) ? snapshot.entries[id].title : 'unresolved'} tone={bad.has(id) || !exists(id) ? 'danger' : 'neutral'} top={top} />
  );
  return (
    <div className={cx('ntw-stateview', `is-${tone}`)}>
      <div className="ntw-stateview-head">
        {tone === 'danger' ? <CircleAlert size={14} /> : tone === 'warning' ? <TriangleAlert size={14} /> : <CircleCheck size={14} />}
        <span>{title}</span>
        <span className="mono dim">digest {snapshot.digest}</span>
      </div>
      <TabRing snapshot={snapshot} marks={marks} readOnly title="Tab ring" />
      {tab && (
        <div className="ntw-stateview-stack">
          <span className="ntw-rp-label">{tab.id} · back → current</span>
          <div className="ntw-stateview-chips">
            {tab.back.slice(-3).map((id, i, a) => chip(id, i === a.length - 1))}
            <span className="ntw-stateview-arrow">→</span>
            {chip(tab.currentEntryId)}
          </div>
          {marks?.branches?.length ? <span className="ntw-rc-branchmark mono">branch {marks.branches.join(', ')} · fork reference broken</span> : null}
          {marks?.events?.length ? <span className="ntw-rc-branchmark mono">event log · #{marks.events.join(', #')} fails verification</span> : null}
        </div>
      )}
    </div>
  );
}
