/**
 * Route "/": the approved landing page. Loaded lazily from App.tsx, so three.js
 * and the shaders are only downloaded when this route is visited.
 */
import { NavTraceLanding } from '../features/landing'
import { APP_PATH } from './routes'
import { navigate } from './router'

export default function LandingRoute() {
  // launchHref keeps a real link (middle-click, open in new tab); onLaunch navigates client-side.
  return <NavTraceLanding launchHref={APP_PATH} onLaunch={() => navigate(APP_PATH)} />
}
