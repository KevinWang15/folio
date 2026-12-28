import { msg } from './i18n/messages.ts'
import { useLanguage } from './i18n/messages.ts'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router'
import { Toaster } from 'sonner'
import { onAppUpdate } from './api.ts'
import { AskHostProvider } from './assistant/AskHost.tsx'
import { basePath } from './lib/base.ts'
import { AccessPage } from './pages/AccessPage.tsx'
import { AskPage } from './pages/AskPage.tsx'
import { AuditPage } from './pages/AuditPage.tsx'
import { DocumentPage } from './pages/DocumentPage.tsx'
import { DrivePage } from './pages/DrivePage.tsx'
import { drivePaths } from './workspace/driveViews.ts'
import { GroupsPage } from './pages/GroupsPage.tsx'
import { HomePage } from './pages/HomePage.tsx'
import { LoginPage } from './pages/LoginPage.tsx'
import { NotificationsPage } from './pages/NotificationsPage.tsx'
import { SignupPage } from './pages/SignupPage.tsx'
import { OrgPage } from './pages/OrgPage.tsx'
import { SettingsPage } from './pages/SettingsPage.tsx'
import { InvitationsPage } from './pages/InvitationsPage.tsx'
import { SharedDocPage } from './pages/SharedDocPage.tsx'
import { SpacePage } from './pages/SpacePage.tsx'
import { setPluginNavigate } from './plugins/bridge.ts'
import { useHookValue } from './plugins/registry.ts'
import type { RouteDefinition } from './plugins/types.ts'
import { NotificationsProvider } from './notifications/NotificationsProvider.tsx'
import { SessionProvider, useSession } from './session/SessionProvider.tsx'
import { Alert, Button, ConfirmHost, LoadingStatus } from './ui/index.ts'
import { ErrorBoundary } from './ui/ErrorBoundary.tsx'
import { WorkspaceProvider } from './workspace/WorkspaceProvider.tsx'

const PluginsPage = lazy(() =>
  import('./pages/PluginsPage.tsx').then(mod => ({ default: mod.PluginsPage })),
)

function RouteFallback({ children }: { children: ReactNode }) {
  return (
    <div className="fl-route-loading">
      <LoadingStatus>{children}</LoadingStatus>
    </div>
  )
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { loading, loadError, session, refresh } = useSession()
  const location = useLocation()

  if (loading) return <RouteFallback>{msg('Loading session…')}</RouteFallback>

  if (loadError) {
    return (
      <main className="fl-auth-page">
        <div className="fl-auth-page__card">
          <h1 style={{ fontSize: '1.2rem' }}>{msg('Could not reach Folio')}</h1>
          <Alert tone="danger">{loadError}</Alert>
          <Button variant="primary" icon="refresh" onClick={() => refresh()}>
            {msg('Retry connection')}</Button>
        </div>
      </main>
    )
  }

  if (!session?.user) {
    const dest = `${location.pathname}${location.search}`
    const loginUrl = dest && dest !== '/' ? `/login?returnTo=${encodeURIComponent(dest)}` : '/login'
    return <Navigate to={loginUrl} replace />
  }

  return <>{children}</>
}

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
    { path: '/login', element: <LoginPage /> },
    { path: '/signup', element: <SignupPage /> },
    { path: '/s/:token/:pageId?', element: <SharedDocPage /> },
    { path: '/p/:root/:pageId?', element: <SharedDocPage /> },
    { path: '/invitations', element: <InvitationsPage /> },
    // Intentionally outside RequireAuth so a broken client plugin can always be rescued at /plugins
    { path: '/plugins', element: <Suspense fallback={<RouteFallback>{msg('Loading page…')}</RouteFallback>}><PluginsPage /></Suspense> },
    { path: '/', element: <RequireAuth><HomePage /></RequireAuth> },
    ...drivePaths.map(view => ({
      path: '/' + view, element: <RequireAuth><DrivePage key={view} view={view} /></RequireAuth>,
    })),
    { path: '/spaces/:id', element: <RequireAuth><SpacePage /></RequireAuth> },
    { path: '/docs/:id', element: <RequireAuth><DocumentPage /></RequireAuth> },
    { path: '/ask', element: <RequireAuth><AskPage /></RequireAuth> },
    { path: '/notifications', element: <RequireAuth><NotificationsPage /></RequireAuth> },
    { path: '/settings', element: <RequireAuth><SettingsPage /></RequireAuth> },
    { path: '/admin/access', element: <RequireAuth><AccessPage /></RequireAuth> },
    { path: '/admin/org', element: <RequireAuth><OrgPage /></RequireAuth> },
    { path: '/admin/groups', element: <RequireAuth><GroupsPage /></RequireAuth> },
    { path: '/admin/audit', element: <RequireAuth><AuditPage /></RequireAuth> },
  ]

  const routes = useHookValue('router.routes', baseRoutes, items => items)

  return (
    <Routes>
      {routes.map(r => (
        <Route key={r.path} path={r.path} element={r.element} />
      ))}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

function PluginNavigateBridge() {
  const navigate = useNavigate()
  useEffect(() => {
    setPluginNavigate(to => navigate(to))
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
