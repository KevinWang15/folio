import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { Toaster } from 'sonner'
import { FolioAssistantProvider } from './assistant/FolioAssistant.tsx'
import { AccessPage } from './pages/AccessPage.tsx'
import { AskPage } from './pages/AskPage.tsx'
import { DocumentPage } from './pages/DocumentPage.tsx'
import { GroupsPage } from './pages/GroupsPage.tsx'
import { HomePage } from './pages/HomePage.tsx'
import { LoginPage } from './pages/LoginPage.tsx'
import { OrgPage } from './pages/OrgPage.tsx'
import { PluginsPage } from './pages/PluginsPage.tsx'
import { SettingsPage } from './pages/SettingsPage.tsx'
import { SharedDocPage } from './pages/SharedDocPage.tsx'
import { SpacePage } from './pages/SpacePage.tsx'
import { useHookValue } from './plugins/registry.ts'
import type { RouteDefinition } from './plugins/types.ts'
import { SessionProvider, useSession } from './session/SessionProvider.tsx'
import { WorkspaceProvider } from './workspace/WorkspaceProvider.tsx'

function RequireAuth({ children }: { children: ReactNode }) {
  const { loading, session } = useSession()
  if (loading) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '100dvh' }}>
        <span className="fl-spinner fl-spinner--lg" />
      </div>
    )
  }
  if (!session?.user) return <Navigate to="/login" replace />
  return <>{children}</>
}

function AppRoutes() {
  const baseRoutes: RouteDefinition[] = [
    { path: '/login', element: <LoginPage /> },
    { path: '/s/:token', element: <SharedDocPage /> },
    { path: '/', element: <RequireAuth><HomePage /></RequireAuth> },
    { path: '/spaces/:id', element: <RequireAuth><SpacePage /></RequireAuth> },
    { path: '/docs/:id', element: <RequireAuth><DocumentPage /></RequireAuth> },
    { path: '/ask', element: <RequireAuth><AskPage /></RequireAuth> },
    { path: '/settings', element: <RequireAuth><SettingsPage /></RequireAuth> },
    { path: '/plugins', element: <RequireAuth><PluginsPage /></RequireAuth> },
    { path: '/admin/access', element: <RequireAuth><AccessPage /></RequireAuth> },
    { path: '/admin/org', element: <RequireAuth><OrgPage /></RequireAuth> },
    { path: '/admin/groups', element: <RequireAuth><GroupsPage /></RequireAuth> },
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

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <WorkspaceProvider>
          <FolioAssistantProvider>
            <AppRoutes />
            <Toaster className="fl-toaster" position="bottom-right" richColors />
          </FolioAssistantProvider>
        </WorkspaceProvider>
      </SessionProvider>
    </BrowserRouter>
  )
}
