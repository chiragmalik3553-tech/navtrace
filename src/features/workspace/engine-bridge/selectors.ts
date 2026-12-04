import type { EntryId, EntryView, SessionSnapshot, TabId } from './types';

/**
 * Pure presentation helpers over view types. These only READ snapshots for display
 * (paths, depth, labels) — they never decide navigation outcomes.
 */

export function activeTab(s: SessionSnapshot) {
  return s.tabs[s.activeTabId];
}

/** root … back … current … forward (in the order Forward would visit them). */
export function activePath(s: SessionSnapshot, tabId: TabId = s.activeTabId): EntryId[] {
  const t = s.tabs[tabId];
  if (!t) return [];
  return [...t.back, t.currentEntryId, ...[...t.forward].reverse()];
}

export function depthOf(s: SessionSnapshot, id: EntryId): number {
  let d = 0;
  let cur = s.entries[id];
  const seen = new Set<EntryId>();
  while (cur && cur.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    d++;
    cur = s.entries[cur.parentId];
  }
  return d;
}

export function ancestry(s: SessionSnapshot, id: EntryId): EntryId[] {
  const out: EntryId[] = [];
  let cur: EntryView | undefined = s.entries[id];
  const seen = new Set<EntryId>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur.id);
    cur = cur.parentId ? s.entries[cur.parentId] : undefined;
  }
  return out;
}

export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function domainOf(url: string): string {
  const u = displayUrl(url);
  if (url.startsWith('navtrace://') || isNewTab(url)) return 'navtrace';
  return u.split('/')[0];
}

/** The engine opens new tabs on about:blank (src/utils/constants.ts NEW_TAB_URL). */
export function isNewTab(url: string): boolean {
  return url === 'about:blank' || url === 'navtrace://new-tab';
}

/**
 * Address-bar input handling, like a browser omnibox: input without a scheme
 * that looks like a host (`en.wikipedia.org/wiki/Stack`) gets `https://`.
 * Everything else is passed through unchanged, so the engine alone decides
 * whether the URL is valid (invalid input is a real REJECTED / INVALID_URL).
 */
export function toNavigableUrl(input: string): string {
  const v = input.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[\w-]+(\.[\w-]+)+:\d/.test(v)) return v;
  return /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(v) ? `https://${v}` : v;
}

export function commandLabel(c: { type: string; url?: string; tabId?: string; branchId?: string }): string {
  if (c.type === 'VISIT') return displayUrl(c.url ?? '');
  if (c.type === 'SWITCH_TAB' || c.type === 'CLOSE_TAB') return c.tabId ?? '';
  if (c.type === 'RESTORE_BRANCH') return c.branchId ?? '';
  return '';
}

export function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}
