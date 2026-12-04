import { Info, Keyboard, Settings2, TriangleAlert } from 'lucide-react';
import { useAdapter } from '../../engine-bridge/WorkspaceProvider';
import { Badge, Kbd, KV, Panel, ScreenHeader, Segmented, Toggle } from '../../components/ui';
import { useUI, type Prefs } from '../workspace/uiStore';

export function SettingsScreen() {
  const adapter = useAdapter();
  const { ui, set } = useUI();
  const p = ui.prefs;
  const setPref = (patch: Partial<Prefs>) => set((s) => ({ prefs: { ...s.prefs, ...patch } }));

  return (
    <div>
      <ScreenHeader icon={Settings2} title="Settings" description="Interface preferences for this workspace. They do not affect engine behaviour." />
      <div className="ntw-settings">
        <Panel title="Interface" icon={Settings2}>
          <div className="ntw-setting">
            <div><strong>Motion</strong><span>“System” follows your OS reduced-motion setting.</span></div>
            <Segmented label="Motion" value={p.motion} onChange={(v) => setPref({ motion: v })}
              options={[{ value: 'system', label: 'System' }, { value: 'reduce', label: 'Reduced' }, { value: 'full', label: 'Full' }]} />
          </div>
          <div className="ntw-setting">
            <div><strong>Animate edge into current page</strong><span>Soft glow on the newest active-path edge in graphs.</span></div>
            <Toggle checked={p.edgeAnimation} onChange={(v) => setPref({ edgeAnimation: v })} label="Animate graph edges" hideLabel />
          </div>
          <div className="ntw-setting">
            <div><strong>Event console open</strong><span>Show the bottom event console expanded.</span></div>
            <Toggle checked={ui.consoleOpen} onChange={(v) => set({ consoleOpen: v })} label="Event console open" hideLabel />
          </div>
          <div className="ntw-setting">
            <div><strong>Compact sidebar</strong><span>Icons only. Toggle anytime with ⌘B.</span></div>
            <Toggle checked={ui.sidebarCollapsed} onChange={(v) => set({ sidebarCollapsed: v })} label="Compact sidebar" hideLabel />
          </div>
        </Panel>

        <Panel title="Keyboard" icon={Keyboard}>
          <KV rows={[
            ['Command palette', <Kbd>⌘K</Kbd>],
            ['Event console', <Kbd>⌘J</Kbd>],
            ['Sidebar', <Kbd>⌘B</Kbd>],
            ['Save session', <Kbd>⌘S</Kbd>],
            ['Back / Forward', <span style={{ display: 'inline-flex', gap: 4 }}><Kbd>⌥←</Kbd><Kbd>⌥→</Kbd><span className="dim"> in simulator</span></span>],
            ['Timeline', <span className="dim">← → Home End on the scrubber</span>],
          ]} />
        </Panel>

        <Panel title="About this build" icon={Info}>
          <KV rows={[
            ['Engine adapter', <span className="mono">{adapter.label}</span>],
            ['Data', adapter.isPrototype ? <Badge tone="warning" icon={TriangleAlert}>Prototype example data</Badge> : <Badge tone="success">Live engine</Badge>],
            ['Storage', adapter.storageAvailable() ? 'IndexedDB available' : 'IndexedDB unavailable'],
          ]} />
        </Panel>
      </div>
    </div>
  );
}
