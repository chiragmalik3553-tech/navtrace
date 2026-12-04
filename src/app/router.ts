/**
 * Minimal client-side router built on the History API (no dependency).
 *
 * - `usePathname()` re-renders on `navigate()` and on browser Back/Forward (popstate).
 * - `navigate()` pushes a history entry, so Back and Forward work as usual.
 * - Scroll restoration is manual: every route change starts at the top of the
 *   page. The landing page's scroll choreography is driven by window.scrollY,
 *   so entering it at an arbitrary restored offset would skip its intro.
 */
import { useSyncExternalStore } from 'react'

const NAVIGATE_EVENT = 'navtrace:navigate'

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange)
  window.addEventListener(NAVIGATE_EVENT, onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener(NAVIGATE_EVENT, onChange)
  }
}

const currentPathname = () => window.location.pathname

export function usePathname(): string {
  return useSyncExternalStore(subscribe, currentPathname, () => '/')
}

/** Client-side navigation to a same-origin path. */
export function navigate(to: string): void {
  if (to === window.location.pathname) return
  window.history.pushState(null, '', to)
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}

/** Call once at startup: the app restores scroll itself (always to the top). */
export function initScrollRestoration(): void {
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'
}
