/**
 * App shell: picks the route and lazy-loads its module (route-level code
 * splitting). The landing page (three.js, shaders) is never downloaded or
 * initialized when /app is opened directly.
 */
import { Suspense, lazy, useLayoutEffect } from 'react'
import { usePathname } from './app/router'
import { resolveRoute } from './app/routes'

const LandingRoute = lazy(() => import('./app/LandingRoute'))
const AppPlaceholder = lazy(() => import('./app/AppPlaceholder'))

/** Shown while the landing chunk loads: the landing background, so there is no flash. */
const landingFallback = <div style={{ position: 'fixed', inset: 0, background: '#050507' }} />

export default function App() {
  const pathname = usePathname()
  const route = resolveRoute(pathname)

  // Every route change starts at the top of the page (see router.ts).
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  if (route === 'landing') {
    return (
      <Suspense fallback={landingFallback}>
        <LandingRoute />
      </Suspense>
    )
  }
  return (
    <Suspense fallback={null}>
      <AppPlaceholder notFound={route === 'not-found'} />
    </Suspense>
  )
}
