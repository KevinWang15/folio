import type { ReactNode } from 'react'
import { NavLink } from 'react-router'
import { msg } from '../i18n/messages.ts'
import { cx } from '../lib/utils.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { Alert, Button, Icon, LoadingStatus, type IconName } from '../ui/index.ts'

interface SectionLink {
  id: string
  label: string
  icon: IconName
}

// A list of sections beside the selected one. Admin and Settings share it.
// A single section shows without the list.
export function SectionLayout({ basePath, sections, label, children }: {
  basePath: string
  sections: readonly SectionLink[]
  label: string
  children: ReactNode
}) {
  return (
    <div className="fl-page fl-sections">
      <div className={cx('fl-sections__layout', sections.length === 1 && 'is-single')}>
        {sections.length > 1 && <nav className="fl-sections__nav" aria-label={label}>
          {sections.map(item => (
            <NavLink key={item.id} to={`${basePath}/${item.id}`}
              className={({ isActive }) => cx('fl-sections__link', isActive && 'is-active')}>
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>}
        <div className="fl-sections__content">{children}</div>
      </div>
    </div>
  )
}

export function PageSection({ title, description, actions, children }: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  usePageTitle(title)
  return (
    <section className="fl-sections__section" aria-labelledby="fl-section-title">
      <header className="fl-sections__head">
        <div>
          <h2 id="fl-section-title">{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="fl-sections__actions">{actions}</div>}
      </header>
      {children}
    </section>
  )
}

// Shared loading and failure states for a screen's data.
export function Loaded({ error, loading, retry, label, children }: {
  error?: string
  loading: boolean
  retry: () => void
  /** What the loading status says; "Loading…" by default. */
  label?: string
  children: () => ReactNode
}) {
  if (error) return <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={retry}>{msg('Retry')}</Button>}>{error}</Alert>
  if (loading) return <LoadingStatus>{label ?? msg('Loading…')}</LoadingStatus>
  return <>{children()}</>
}
