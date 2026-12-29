import { msg } from '../i18n/messages.ts'
import { Suspense, useContext, useMemo } from 'react'
import { UNSAFE_NavigationContext, useRoutes, type RouteObject } from 'react-router'
import { PageTitleScope } from '../lib/usePageTitle.ts'
import { RouteFallback } from '../session/RequireAuth.tsx'
import { EmptyState } from '../ui/index.ts'
import { routeElement, useAppRoutes } from './appRoutes.tsx'
import { FrameContext } from './frameContext.ts'
import { viewNavigator, type ViewLocation } from './viewNavigator.ts'

const VIEW = { kind: 'view' } as const

/**
 * Any Folio page, drawn where you put this: for layouts that show pages in windows, tabs or side by side. The
 * view is at `location`; links and redirects inside it call `onNavigate(location, { replace })` instead of
 * moving the app, so the host decides where the view goes. The page keeps its own top bar, and its title goes
 * to `onTitle` instead of the browser tab. Keep `onNavigate` and `onTitle` stable.
 */
export function PageView({ location, onNavigate, onTitle }: {
  location: ViewLocation
  onNavigate: (location: ViewLocation, options: { replace: boolean }) => void
  onTitle?: (title: string) => void
}) {
  const routes = useAppRoutes()
  const { pathname, search, hash } = location
  const tree = useMemo<RouteObject[]>(() => [
    ...routes.map(route => ({ path: route.path, element: routeElement(route) })),
    { path: '*', element: <EmptyState icon="alert" title={msg('This page doesn’t exist.')} /> },
  ], [routes])
  const page = useRoutes(tree, { pathname, search, hash, state: null, key: `${pathname}${search}${hash}` })
  // React Router reads navigation from this context; a view gives its pages a navigator of its own.
  const app = useContext(UNSAFE_NavigationContext)
  const navigation = useMemo(() => ({ ...app, navigator: viewNavigator(app.navigator, onNavigate) }), [app, onNavigate])
  const view = (
    <UNSAFE_NavigationContext value={navigation}>
      <FrameContext value={VIEW}>
        <div className="fl-page-view">
          <Suspense fallback={<RouteFallback>{msg('Loading page…')}</RouteFallback>}>{page}</Suspense>
        </div>
      </FrameContext>
    </UNSAFE_NavigationContext>
  )
  return onTitle ? <PageTitleScope onTitle={onTitle}>{view}</PageTitleScope> : view
}
