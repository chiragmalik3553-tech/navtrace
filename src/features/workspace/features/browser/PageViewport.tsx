import { ArrowUpRight, Info } from 'lucide-react';
import type { EntryView, SessionSnapshot, TabView } from '../../engine-bridge/types';
import { depthOf, displayUrl, domainOf, isNewTab } from '../../engine-bridge/selectors';
import { KV } from '../../components/ui';
import { BrandMark } from '../workspace/TopBar';
// Example link suggestions (inputs only: clicking one dispatches a real VISIT).
import { NEW_TAB_SUGGESTIONS, SITE_LINKS } from '../../content/examples';

const FAVICON_TONES = ['#426BFF', '#FF6537', '#8960D8', '#3DB389', '#E3A23B', '#7296FF'];

export function Favicon({ url, size = 18 }: { url: string; size?: number }) {
  const d = domainOf(url);
  if (isNewTab(url) || !url) return <span className="ntw-favicon is-new" style={{ width: size, height: size }}><BrandMark size={size - 6} /></span>;
  let h = 0;
  for (let i = 0; i < d.length; i++) h = (h * 31 + d.charCodeAt(i)) >>> 0;
  const c = FAVICON_TONES[h % FAVICON_TONES.length];
  const letter = d.replace(/^(www|en|developer|html)\./, '').charAt(0).toUpperCase();
  return (
    <span className="ntw-favicon" style={{ width: size, height: size, color: c, borderColor: `${c}55`, background: `${c}1a`, fontSize: size * 0.56 }}>
      {letter}
    </span>
  );
}

export function PageViewport({ snapshot, entry, tab, dir, onVisit }: {
  snapshot: SessionSnapshot; entry: EntryView; tab: TabView; dir: 'back' | 'forward' | 'visit' | 'none'; onVisit: (url: string) => void;
}) {
  const newTab = isNewTab(entry.url);
  const links = (newTab ? NEW_TAB_SUGGESTIONS : SITE_LINKS[domainOf(entry.url)] ?? NEW_TAB_SUGGESTIONS).filter((u) => u !== entry.url).slice(0, 4);
  const path = displayUrl(entry.url).split('/').slice(1);

  return (
    <div className="ntw-viewport">
      <div className="ntw-viewport-note">
        <Info size={13} strokeWidth={1.75} />
        <span>Modeled page. NavTrace simulates navigation state — websites are not loaded or embedded.</span>
      </div>
      <div className={`ntw-page is-${dir}`} key={entry.id}>
        {newTab ? (
          <div className="ntw-newtab">
            <BrandMark size={28} />
            <h2>New tab <span className="mono dim">{tab.id}</span></h2>
            <p className="muted">Choose a page, or type an address above. Each choice becomes a VISIT command.</p>
            <div className="ntw-page-links">
              {links.map((u) => (
                <button key={u} type="button" className="ntw-page-link" onClick={() => onVisit(u)}>
                  <Favicon url={u} size={16} />
                  <span className="mono">{displayUrl(u)}</span>
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="ntw-page-grid">
            <article className="ntw-page-body">
              <div className="ntw-page-domain">
                <Favicon url={entry.url} size={22} />
                <span className="mono">{domainOf(entry.url)}</span>
              </div>
              <h2>{entry.title}</h2>
              <div className="ntw-page-path mono">
                {path.length ? path.map((p, i) => <span key={i}>/{decodeURIComponent(p)}</span>) : <span>/</span>}
              </div>
              <div className="ntw-skeleton" aria-hidden="true">
                <span style={{ width: '92%' }} /><span style={{ width: '78%' }} /><span style={{ width: '86%' }} /><span style={{ width: '54%' }} />
              </div>
              <div className="ntw-page-links-label">Links on this page</div>
              <div className="ntw-page-links">
                {links.map((u) => (
                  <button key={u} type="button" className="ntw-page-link" onClick={() => onVisit(u)}>
                    <Favicon url={u} size={16} />
                    <span className="mono">{displayUrl(u)}</span>
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              </div>
            </article>
            <aside className="ntw-page-meta">
              <KV rows={[
                ['Entry', <span className="mono">{entry.id}</span>],
                ['Tab', <span className="mono">{tab.id}{tab.id === snapshot.activeTabId ? ' · active' : ''}</span>],
                ['Depth', <span className="mono">{depthOf(snapshot, entry.id)}</span>],
                ['Parent', <span className="mono">{entry.parentId ?? '— root'}</span>],
                ['Back', tab.back.length ? <span className="ntw-avail is-yes">available · {tab.back.length}</span> : <span className="ntw-avail">none</span>],
                ['Forward', tab.forward.length ? <span className="ntw-avail is-yes">available · {tab.forward.length}</span> : <span className="ntw-avail">none</span>],
                ['Created at', <span className="mono">#{entry.createdAtSeq}</span>],
              ]} />
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
