/**
 * Route table for the NavTrace web app (Phase 9A: landing page + placeholder).
 * Pure functions only, so route resolution is testable without a DOM.
 */

export type RouteName = 'landing' | 'app' | 'not-found'

export const LANDING_PATH = '/'
export const APP_PATH = '/app'

/** Maps a URL pathname to a route. Trailing slashes are ignored ("/app/" is "/app"). */
export function resolveRoute(pathname: string): RouteName {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname
  if (normalized === LANDING_PATH) return 'landing'
  if (normalized === APP_PATH) return 'app'
  return 'not-found'
}
