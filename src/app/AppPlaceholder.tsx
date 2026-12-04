/**
 * Unknown paths: a minimal "not found" page with a link back to the landing
 * page. (Until Phase 9B it was also the temporary /app placeholder; /app is now
 * the workspace, see WorkspaceRoute.tsx.)
 */
import type { MouseEvent } from 'react'
import { LANDING_PATH } from './routes'
import { navigate } from './router'
import './app-placeholder.css'

export default function AppPlaceholder({ notFound = false }: { notFound?: boolean }) {
  const home = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(LANDING_PATH)
  }
  return (
    <main className="nt-app-placeholder">
      <h1>{notFound ? 'Page not found' : 'NavTrace workspace'}</h1>
      <p>{notFound ? 'There is nothing at this address.' : 'The application workspace is not available yet.'}</p>
      <a href={LANDING_PATH} onClick={home}>Back to the landing page</a>
    </main>
  )
}
