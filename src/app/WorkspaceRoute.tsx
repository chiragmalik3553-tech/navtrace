/**
 * Route "/app": the approved NavTrace workspace, connected to the real engine.
 *
 * One EngineAdapter (and so one authoritative engine per open session) exists
 * for the lifetime of the page. It is created on the first visit to /app,
 * outside React state, so StrictMode's double render/mount cannot create a
 * second one, and leaving for the landing page and coming back keeps the
 * user's open sessions. Saved sessions live in IndexedDB.
 */
import { useEffect } from 'react'
import { WorkspaceApp } from '../features/workspace/features/workspace/WorkspaceApp'
import { EngineAdapter } from '../features/workspace/engine-bridge/EngineAdapter'
import { STARTER_SESSION } from '../features/workspace/content/examples'
import { LANDING_PATH } from './routes'
import { navigate } from './router'

let adapter: EngineAdapter | null = null

function workspaceAdapter(): EngineAdapter {
  adapter ??= new EngineAdapter({ starter: { name: 'research-session', commands: STARTER_SESSION } })
  return adapter
}

export default function WorkspaceRoute() {
  // The handoff's workspace title while /app is shown; the landing title comes back on leaving.
  useEffect(() => {
    const previous = document.title
    document.title = 'NavTrace — Workspace'
    return () => { document.title = previous }
  }, [])
  return <WorkspaceApp adapter={workspaceAdapter()} onExitToLanding={() => navigate(LANDING_PATH)} />
}
