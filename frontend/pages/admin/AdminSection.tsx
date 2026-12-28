import type { ReactNode } from 'react'
import { usePageTitle } from '../../lib/usePageTitle.ts'
import { Alert, Button, LoadingStatus } from '../../ui/index.ts'
import { msg } from '../../i18n/messages.ts'

export function AdminSection({ title, description, actions, children }: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  usePageTitle(title)
  return (
    <section className="fl-admin__section" aria-labelledby="fl-admin-title">
      <header className="fl-admin__head">
        <div>
          <h2 id="fl-admin-title">{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="fl-admin__actions">{actions}</div>}
      </header>
      {children}
    </section>
  )
}

// Shared loading and failure states for admin data.
export function Loaded({ error, loading, retry, children }: {
  error?: string
  loading: boolean
  retry: () => void
  children: () => ReactNode
}) {
  if (error) return <Alert tone="danger">{error} <Button size="sm" icon="refresh" onClick={retry}>{msg('Retry')}</Button></Alert>
  if (loading) return <LoadingStatus>{msg('Loading…')}</LoadingStatus>
  return <>{children()}</>
}
