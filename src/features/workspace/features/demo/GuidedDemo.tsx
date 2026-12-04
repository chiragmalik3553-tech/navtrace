import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CirclePlay, Play, X } from 'lucide-react';
import { useAdapter } from '../../engine-bridge/WorkspaceProvider';
import { Button, IconButton, cx } from '../../components/ui';
import { useUI, type UIState } from '../workspace/uiStore';
import { DEMO_STEPS } from './demoSteps';
import './demo.css';

/** Floating step-by-step demo. Each step runs real adapter calls; the user advances one step at a time. */
export function GuidedDemo() {
  const adapter = useAdapter();
  const api = useUI();
  const memo = useRef<Record<string, string>>({});
  const { step, ran, busy } = api.ui.demo;
  const s = DEMO_STEPS[step];
  const done = !!ran[step];
  const last = step === DEMO_STEPS.length - 1;
  const setDemo = (patch: Partial<UIState['demo']>) => api.set((st) => ({ demo: { ...st.demo, ...patch } }));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [step]);

  const run = async () => {
    setDemo({ busy: true });
    setError(null);
    try {
      await s.run({ adapter, ui: api, memo: memo.current });
      api.set((st) => {
        const r = [...st.demo.ran];
        r[step] = true;
        return { demo: { ...st.demo, busy: false, ran: r } };
      });
    } catch (e) {
      setDemo({ busy: false });
      setError((e as Error).message);
      api.toast(`Step failed: ${(e as Error).message}`, 'danger');
    }
  };

  return (
    <aside className={cx('ntw-demo', api.ui.consoleOpen && 'is-raised')} aria-label="Guided demo" aria-live="polite">
      <header className="ntw-demo-head">
        <CirclePlay size={14} strokeWidth={1.75} />
        <span>Guided demo</span>
        <span className="mono dim">{String(step + 1).padStart(2, '0')} / {DEMO_STEPS.length}</span>
        <IconButton size="sm" icon={X} label="Exit demo" tipSide="left" onClick={() => setDemo({ active: false })} />
      </header>
      <div className="ntw-demo-progress" aria-hidden="true">
        {DEMO_STEPS.map((_, i) => <span key={i} className={cx(ran[i] && 'is-done', i === step && 'is-on')} />)}
      </div>
      <div className="ntw-demo-body" key={step}>
        <h3>{s.title}</h3>
        <p>{s.body}</p>
        {done && <span className="ntw-demo-ran"><Check size={12} /> Ran on the engine — results are live in the workspace</span>}
        {error && !done && <p className="ntw-reason is-bad" role="alert">Step failed: {error}. Fix the cause and run the step again.</p>}
      </div>
      <footer className="ntw-demo-foot">
        <Button size="sm" variant="ghost" icon={ArrowLeft} disabled={step === 0 || busy} onClick={() => setDemo({ step: step - 1 })}>Back</Button>
        {!done ? (
          <Button size="sm" variant="primary" icon={Play} loading={busy} onClick={run}>Run step</Button>
        ) : last ? (
          <Button size="sm" variant="primary" icon={Check} onClick={() => setDemo({ active: false })}>Finish</Button>
        ) : (
          <Button size="sm" variant="primary" iconRight={ArrowRight} onClick={() => setDemo({ step: step + 1 })}>Next step</Button>
        )}
      </footer>
    </aside>
  );
}
