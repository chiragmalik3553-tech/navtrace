/**
 * Route "/app" (and unknown paths): a deliberately minimal temporary placeholder.
 * The real application workspace is not designed or implemented yet; it needs
 * separate project-owner approval.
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
