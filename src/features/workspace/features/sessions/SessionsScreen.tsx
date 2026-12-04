import { useEffect, useRef, useState } from 'react';
import {
  CircleAlert, CircleCheck, Download, FileJson, FolderOpen, HardDrive, LifeBuoy, Pencil, Save, Search, Trash2, TriangleAlert, Upload, type LucideIcon,
} from 'lucide-react';
import { useAdapter, useWorkspace } from '../../engine-bridge/WorkspaceProvider';
import type { SessionMeta } from '../../engine-bridge/types';
import { Badge, Banner, Button, Dialog, EmptyState, IconButton, ScreenHeader, Segmented, TextInput, cx, type Tone } from '../../components/ui';
import { useUI } from '../workspace/uiStore';
import './sessions.css';

type BannerState = { tone: Tone; icon: LucideIcon; title: string; body?: string; actions?: Array<{ label: string; run: () => void }> } | null;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SessionsScreen() {
  const adapter = useAdapter();
  const { session } = useWorkspace();
  const { go, toast } = useUI();
  const [list, setList] = useState<SessionMeta[] | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'original' | 'alternative'>('all');
  const [banner, setBanner] = useState<BannerState>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [confirmDel, setConfirmDel] = useState<SessionMeta | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const refresh = () => adapter.listSessions().then(setList, (e: unknown) => {
    setList([]);
    setBanner({ tone: 'danger', icon: HardDrive, title: 'Could not list sessions', body: message(e) });
  });
  useEffect(() => { void refresh(); }, [session.id, session.revision, session.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const storageOk = adapter.storageAvailable();
  const shown = list;
  const rows = (shown ?? []).filter((s) => (filter === 'all' || s.kind === filter) && s.name.toLowerCase().includes(q.toLowerCase()));

  const save = async () => {
    setSaving(true);
    const r = await adapter.saveSession();
    setSaving(false);
    if (r.ok) {
      setBanner({ tone: 'success', icon: CircleCheck, title: `Saved “${session.name}” · rev ${r.revision}`, body: 'Stored locally in this browser.' });
    } else if (r.reason === 'CONFLICT') {
      setBanner({
        tone: 'warning', icon: TriangleAlert, title: 'Revision conflict — nothing was overwritten',
        body: `The stored copy is at rev ${r.storedRevision}; your session is based on rev ${r.localRevision}.`,
        actions: [{ label: 'Save as a copy', run: async () => {
          try {
            const c = await adapter.saveSessionAsCopy(`${session.name} (copy)`);
            setBanner({ tone: 'success', icon: CircleCheck, title: `Saved as “${c.name}”` });
          } catch (e) {
            setBanner({ tone: 'danger', icon: CircleAlert, title: 'Copy not saved', body: message(e) });
          }
          void refresh();
        } }],
      });
    } else if (r.reason === 'STORAGE_UNAVAILABLE') {
      setBanner({ tone: 'danger', icon: HardDrive, title: 'Local storage unavailable', body: r.detail + ' Export the session as JSON to keep a copy.' });
    } else {
      setBanner({ tone: 'danger', icon: CircleAlert, title: 'Session not saved — nothing was overwritten', body: r.detail });
    }
    void refresh();
  };

  const onImport = async (f: File) => {
    setImporting(true);
    try {
      const meta = await adapter.importSession(await f.text());
      setBanner({ tone: 'success', icon: CircleCheck, title: `Imported “${meta.name}”`, body: `${meta.eventCount} events replayed and verified.` });
      void refresh();
    } catch (e) {
      setBanner({ tone: 'danger', icon: FileJson, title: 'Invalid import', body: `${f.name}: ${(e as Error).message} Nothing was added.` });
    } finally {
      setImporting(false);
      if (file.current) file.current.value = '';
    }
  };

  const exportOne = async (s: SessionMeta) => {
    let json: string;
    try {
      json = await adapter.exportSession(s.id);
    } catch (e) {
      setBanner({ tone: 'danger', icon: FileJson, title: `“${s.name}” was not exported`, body: message(e) });
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = `${s.name.replace(/[^\w.-]+/g, '-')}.navtrace.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${s.name}`, 'success');
  };

  const load = async (s: SessionMeta) => {
    try {
      await adapter.loadSession(s.id);
      toast(`Loaded ${s.name}`, 'success');
    } catch (e) {
      setBanner({ tone: 'danger', icon: CircleAlert, title: `“${s.name}” could not be opened`, body: message(e) });
    }
  };

  const commitRename = async (id: string) => {
    if (renaming !== id) return;
    setRenaming(null);
    try {
      if (renameVal.trim()) await adapter.renameSession(id, renameVal.trim());
    } catch (e) {
      setBanner({ tone: 'danger', icon: CircleAlert, title: 'Rename failed — nothing was changed', body: message(e) });
    }
    void refresh();
  };

  return (
    <div className="ntw-sessions">
      <ScreenHeader icon={FolderOpen} title="Saved Sessions"
        description="Sessions are stored locally in this browser with IndexedDB. Storage is not encrypted and may be cleared by the browser — export JSON to keep a copy."
        actions={
          <>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImport(f); }} />
            <Button icon={Upload} onClick={() => file.current?.click()} loading={importing}>Import JSON</Button>
            <Button variant="primary" icon={Save} onClick={save} loading={saving} disabled={!storageOk}>Save current session</Button>
          </>
        } />

      <div className="ntw-sess-body">
        {!storageOk && (
          <Banner tone="danger" icon={HardDrive} title="Local storage unavailable">
            IndexedDB could not be opened (private mode or storage blocked). You can keep working and export sessions as JSON.
          </Banner>
        )}
        {banner && (
          <Banner tone={banner.tone} icon={banner.icon} title={banner.title} onClose={() => setBanner(null)}
            actions={banner.actions?.map((a) => <Button key={a.label} size="sm" onClick={a.run}>{a.label}</Button>)}>
            {banner.body}
          </Banner>
        )}

        <div className="ntw-sess-toolbar">
          <TextInput icon={Search} placeholder="Search sessions" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search sessions" className="ntw-sess-search" />
          <Segmented label="Session type" value={filter} onChange={setFilter}
            options={[{ value: 'all', label: 'All' }, { value: 'original', label: 'Original' }, { value: 'alternative', label: 'Alternative' }]} />
        </div>

        <div className="ntw-sess-table" role="table" aria-label="Saved sessions">
          <div className="ntw-sess-row is-head" role="row">
            <span role="columnheader">Name</span><span role="columnheader">Type</span><span role="columnheader">Events</span>
            <span role="columnheader">Revision</span><span role="columnheader">Status</span><span role="columnheader" className="ta-r">Actions</span>
          </div>
          {shown === null && Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="ntw-sess-row is-skeleton" role="row" aria-hidden="true">
              {[160, 120, 40, 90, 70, 110].map((w, j) => <span key={j}><i style={{ width: w }} /></span>)}
            </div>
          ))}
          {shown && rows.length === 0 && (
            <EmptyState icon={FolderOpen} title={shown.length ? 'No sessions match' : 'No saved sessions yet'}
              actions={!shown.length ? <><Button variant="primary" icon={Save} onClick={save} disabled={!storageOk}>Save current session</Button><Button icon={Upload} onClick={() => file.current?.click()}>Import JSON</Button></> : undefined}>
              {shown.length ? 'Try a different search or filter.' : 'Save the current session or import a NavTrace JSON export to see it here.'}
            </EmptyState>
          )}
          {rows.map((s) => {
            const open = s.id === session.id;
            return (
              <div key={s.id} className={cx('ntw-sess-row', open && 'is-open')} role="row">
                <span className="ntw-sess-name" role="cell">
                  {renaming === s.id ? (
                    <input autoFocus className="ntw-textfield" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} aria-label="New name"
                      onKeyDown={(e) => { if (e.key === 'Enter') void commitRename(s.id); if (e.key === 'Escape') setRenaming(null); }} onBlur={() => void commitRename(s.id)} />
                  ) : (
                    <>
                      <span className={cx('ntw-session-dot', s.kind === 'alternative' && 'is-alt')} aria-hidden="true" />
                      <span className="ntw-sess-title">{s.name}</span>
                      {open && <Badge tone="blue">Open</Badge>}
                    </>
                  )}
                </span>
                <span role="cell">
                  {s.kind === 'alternative'
                    ? <span className="ntw-sess-type"><Badge tone="violet">Alternative</Badge><span className="mono dim">← {s.parentName} @#{s.forkedAtSeq}</span></span>
                    : <Badge>Original</Badge>}
                </span>
                <span role="cell" className="mono tnum">{s.eventCount}</span>
                <span role="cell" className="ntw-sess-rev">
                  <span className="mono">{s.unsaved ? '—' : `rev ${s.revision}`}</span>
                  <span className={s.dirty || s.unsaved ? 'is-dirty' : 'is-saved'}>{s.unsaved ? 'never saved' : s.dirty ? 'unsaved changes' : 'saved'}</span>
                </span>
                <span role="cell">
                  {s.health === 'HEALTHY' && <Badge tone="success">Healthy</Badge>}
                  {s.health === 'DAMAGED' && <Badge tone="danger" icon={CircleAlert}>Damaged</Badge>}
                  {s.health === 'RECOVERY_AVAILABLE' && <Badge tone="warning" icon={LifeBuoy}>Recovery available</Badge>}
                </span>
                <span role="cell" className="ntw-sess-actions">
                  {s.health !== 'HEALTHY'
                    ? <Button size="sm" variant="danger" icon={LifeBuoy} onClick={() => go('recovery', { recovery: { scenarioId: `stored:${s.id}`, run: null, running: false } })}>Recovery Lab</Button>
                    : <Button size="sm" disabled={open} onClick={() => load(s)}>{open ? 'Loaded' : 'Load'}</Button>}
                  <IconButton size="sm" icon={Pencil} label={`Rename ${s.name}`} tip="Rename" onClick={() => { setRenaming(s.id); setRenameVal(s.name); }} />
                  <IconButton size="sm" icon={Download} label={`Export ${s.name} as JSON`} tip="Export JSON" onClick={() => exportOne(s)} />
                  <IconButton size="sm" icon={Trash2} label={`Delete ${s.name}`} tip={open ? 'Load another session first' : 'Delete'} tipSide="left" disabled={open} onClick={() => setConfirmDel(s)} />
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <Dialog open={!!confirmDel} tone="danger" title={`Delete “${confirmDel?.name}”?`} onClose={() => setConfirmDel(null)}
        actions={<>
          <Button variant="ghost" onClick={() => setConfirmDel(null)}>Cancel</Button>
          <Button variant="danger" icon={Trash2} onClick={async () => {
            const s = confirmDel!;
            setConfirmDel(null);
            try {
              await adapter.deleteSession(s.id);
              toast(`Deleted ${s.name}`, 'neutral');
            } catch (e) {
              setBanner({ tone: 'danger', icon: CircleAlert, title: `“${s.name}” was not deleted`, body: message(e) });
            }
            void refresh();
          }}>Delete session</Button>
        </>}>
        This removes the local copy of {confirmDel?.eventCount} recorded events from this browser. JSON files you exported are not affected.
        {confirmDel?.kind === 'original' && list?.some((x) => x.parentId === confirmDel.id) && <> Alternatives forked from it keep their own copy and lineage label.</>}
      </Dialog>
    </div>
  );
}
