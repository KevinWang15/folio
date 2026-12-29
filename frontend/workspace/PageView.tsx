import { msg } from '../i18n/messages.ts'
import { Suspense } from 'react'
import { Route, Routes } from 'react-router'
import { PageTitleScope } from '../lib/usePageTitle.ts'
import { RouteFallback } from '../session/RequireAuth.tsx'
import { EmptyState } from '../ui/index.ts'
import { routeElement, useAppRoutes } from './appRoutes.tsx'
import { FrameContext } from './frameContext.ts'

const VIEW = { kind: 'view' } as const

/**
 * Any Folio page, at `location`, drawn where you put this: for layouts that show pages in windows, tabs or
 * side by side. The page keeps its own top bar; Folio's app actions, sidebar and dialogs stay in the frame.
 * `onTitle` receives the page's title instead of the browser tab; keep it stable.
 */
export function PageView({ location, onTitle }: {
  location: { pathname: string; search?: string; hash?: string }
  onTitle?: (title: string) => void
}) {
  const routes = useAppRoutes()
  const { pathname, search = '', hash = '' } = location
  const view = (
    <FrameContext value={VIEW}>
      <div className="fl-page-view">
        <Suspense fallback={<RouteFallback>{msg('Loading page…')}</RouteFallback>}>
          <Routes location={{ pathname, search, hash, state: null, key: `${pathname}${search}${hash}` }}>
            {routes.map(route => <Route key={route.path} path={route.path} element={routeElement(route)} />)}
            <Route path="*" element={<EmptyState icon="alert" title={msg('This page doesn’t exist.')} />} />
          </Routes>
        </Suspense>
      </div>
    </FrameContext>
  )
  return onTitle ? <PageTitleScope onTitle={onTitle}>{view}</PageTitleScope> : view
}
