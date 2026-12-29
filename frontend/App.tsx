import { msg, useLanguage } from './i18n/messages.ts'
import { Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BrowserRouter, Navigate, Outlet, useLocation, useNavigate, useRoutes } from 'react-router'
import { Toaster } from 'sonner'
import { onAppUpdate } from './api.ts'
import { AskHostProvider } from './assistant/AskHost.tsx'
import { basePath } from './lib/base.ts'
import { AskPage } from './pages/AskPage.tsx'
import { DrivePage } from './pages/DrivePage.tsx'
import { drivePaths } from './workspace/driveViews.ts'
import { HomePage } from './pages/HomePage.tsx'
import { AdminPage, DocumentPage, HelpPage, PluginsPage, SettingsPage } from './pages/lazyPages.ts'
import { LoginPage } from './pages/LoginPage.tsx'
import { NotificationsPage } from './pages/NotificationsPage.tsx'
import { SignupPage } from './pages/SignupPage.tsx'
import { InvitationsPage } from './pages/InvitationsPage.tsx'
import { SharedDocPage } from './pages/SharedDocPage.tsx'
import { SpacePage } from './pages/SpacePage.tsx'
import { setPluginNavigate } from './plugins/host.ts'
import { useListHook } from './plugins/registry.ts'
import type { RouteDefinition } from './plugins/types.ts'
import { NotificationsProvider } from './notifications/NotificationsProvider.tsx'
import { SessionProvider, useSession } from './session/SessionProvider.tsx'
import { Button, ConfirmHost } from './ui/index.ts'
import { ErrorBoundary } from './ui/ErrorBoundary.tsx'
import { AppRoutesContext, isSignedInPage, routeTree } from './workspace/appRoutes.tsx'
import { AppFrame } from './workspace/AppFrame.tsx'
import { WorkspaceProvider } from './workspace/WorkspaceProvider.tsx'
import { RouteFallback } from './session/RequireAuth.tsx'


function UpdateBanner() {
  const [updateAvailable, setUpdateAvailable] = useState(false)

  useEffect(() => onAppUpdate(() => setUpdateAvailable(true)), [])

  if (!updateAvailable) return null
  return (
    <div className="fl-update-banner" role="status">
      <span>{msg('A new version of Folio has been deployed.')}</span>
      <Button size="sm" variant="primary" icon="refresh" onClick={() => window.location.reload()}>
        {msg('Reload')}</Button>
    </div>
  )
}

function AppRoutes() {
  const baseRoutes: RouteDefinition[] = [
    { path: '/login', element: <LoginPage />, frame: false },
    { path: '/signup', element: <SignupPage />, frame: false },
    { path: '/s/:token/:pageId?', element: <SharedDocPage />, frame: false },
    { path: '/p/:root/:pageId?', element: <SharedDocPage />, frame: false },
    { path: '/invitations', element: <InvitationsPage />, frame: false },
    // Open to everyone, so a broken client plugin can always be rescued at /plugins
    { path: '/plugins', element: <PluginsPage /> },
    // Help works signed out too, and plugins can't change it.
    { path: '/help/*', element: <HelpPage /> },
    { path: '/', element: <HomePage />, signedIn: true },
    ...drivePaths.map(view => ({ path: '/' + view, element: <DrivePage key={view} view={view} />, signedIn: true })),
    // These lists became Home tabs. Keep saved links working.
    { path: '/recent', element: <Navigate to="/" replace />, frame: false },
    { path: '/favorites', element: <Navigate to="/?tab=favorites" replace />, frame: false },
    { path: '/shared', element: <Navigate to="/?tab=shared" replace />, frame: false },
    { path: '/spaces/:id', element: <SpacePage />, signedIn: true },
    { path: '/docs/:id', element: <DocumentPage />, signedIn: true },
    { path: '/ask', element: <AskPage />, signedIn: true },
    { path: '/notifications', element: <NotificationsPage />, signedIn: true },
    { path: '/settings/:section?', element: <SettingsPage />, signedIn: true },
    { path: '/admin/:section?', element: <AdminPage />, signedIn: true },
  ]

  const routes = useListHook('router.routes', { items: baseRoutes })
  const page = useRoutes(routeTree(routes, <FramedPages routes={routes} />))

  return (
    <AppRoutesContext value={routes}>
      <Suspense fallback={<RouteFallback>{msg('Loading page…')}</RouteFallback>}>{page}</Suspense>
    </AppRoutesContext>
  )
}

// A page that is still loading shows inside the frame, so the frame doesn't blink away. A page for signed-in
// people, while nobody is, goes without the frame: RequireAuth sends the visitor to sign in.
function FramedPages({ routes }: { routes: readonly RouteDefinition[] }) {
  const { session } = useSession()
  const { pathname } = useLocation()
  if (!session?.user && isSignedInPage(routes, pathname)) return <Outlet />
  return (
    <AppFrame>
      <Suspense fallback={<RouteFallback>{msg('Loading page…')}</RouteFallback>}>
        <Outlet />
      </Suspense>
    </AppFrame>
  )
}

function PluginNavigateBridge() {
  const navigate = useNavigate()
  useEffect(() => {
    setPluginNavigate((to, options) => navigate(to, options))
    return () => setPluginNavigate(null)
  }, [navigate])
  return null
}

export function App() {
  useLanguage()
  return (
    <ErrorBoundary label="app">
      <BrowserRouter basename={basePath() || undefined}>
        <PluginNavigateBridge />
        <SessionProvider>
          <NotificationsProvider>
            <WorkspaceProvider>
              <AskHostProvider>
                <UpdateBanner />
                <AppRoutes />
                <ConfirmHost />
                {createPortal(
                  <Toaster className="fl-toaster" position="bottom-right" closeButton />,
                  document.getElementById('toast-root')!,
                )}
              </AskHostProvider>
            </WorkspaceProvider>
          </NotificationsProvider>
        </SessionProvider>
      </BrowserRouter>
    </ErrorBoundary>
  )
}
