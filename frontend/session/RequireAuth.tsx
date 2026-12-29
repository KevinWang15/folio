import { msg } from '../i18n/messages.ts'
import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { signInPage } from '#shared/pages.ts'
import { Alert, Button, RouteFallback } from '../ui/index.ts'
import { useSession } from './SessionProvider.tsx'

/** Renders children for signed-in users and sends everyone else to sign in, then back. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { loading, loadError, session, refresh } = useSession()
  const location = useLocation()

  if (loading) return <RouteFallback>{msg('Loading session…')}</RouteFallback>

  if (loadError) {
    return (
      <main className="fl-auth-page">
        <div className="fl-auth-page__card">
          <h1 className="fl-auth-page__title">{msg('Could not reach Folio')}</h1>
          <Alert tone="danger">{loadError}</Alert>
          <Button variant="primary" icon="refresh" onClick={() => refresh()}>
            {msg('Retry connection')}</Button>
        </div>
      </main>
    )
  }

  if (!session?.user) return <Navigate to={signInPage(`${location.pathname}${location.search}`)} replace />

  return <>{children}</>
}
