import { msg } from '../i18n/messages.ts'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { AUDIT_PATH, type AuditEntryView, type AuditLogResponse } from '#shared/audit.ts'
import { api, ApiError } from '../api.ts'
import { formatDateTime, formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, LoadingStatus, Badge, Button, EmptyState } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

const ACTION_FILTERS = [
  { value: '', get label() { return msg('All events') } },
  { value: 'auth.', get label() { return msg('Authentication & Impersonation') } },
  { value: 'user.', get label() { return msg('User Accounts & Admin') } },
  { value: 'rbac.', get label() { return msg('Roles, Groups & Bindings') } },
  { value: 'org.', get label() { return msg('Organization Hierarchy') } },
  { value: 'document.', get label() { return msg('Documents, Versions & Shares') } },
  { value: 'space.', get label() { return msg('Spaces') } },
  { value: 'token.', get label() { return msg('Personal Access Tokens') } },
  { value: 'settings.', get label() { return msg('Settings') } },
] as const

function actionTone(action: string): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  if (action.includes('fail') || action.includes('delete') || action.includes('revoke') || action.includes('purge')) return 'danger'
  if (action.includes('impersonate') || action.includes('admin') || action.includes('restore')) return 'warning'
  if (action.includes('create') || action.includes('login')) return 'success'
  return 'accent'
}

export function AuditPage() {
  const { canGlobal } = useSession()
  const [entries, setEntries] = useState<AuditEntryView[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [actionFilter, setActionFilter] = useState('')
  const [targetTypeFilter, setTargetTypeFilter] = useState('')
  const [targetIdFilter, setTargetIdFilter] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canReadAudit = canGlobal('audit.read')
  const loadAbortRef = useRef<AbortController | null>(null)

  const pageTitle = msg('Audit Log — Folio')
  useEffect(() => { document.title = pageTitle }, [pageTitle])

  const loadEntries = useCallback(async (cursor?: string | null) => {
    loadAbortRef.current?.abort()
    if (!canReadAudit) {
      setLoading(false)
      return
    }
    const abort = new AbortController()
    loadAbortRef.current = abort
    if (cursor) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ limit: '50' })
      if (actionFilter) qs.set('action', actionFilter)
      if (targetTypeFilter) qs.set('targetType', targetTypeFilter)
      if (targetIdFilter.trim()) qs.set('targetId', targetIdFilter.trim())
      if (cursor) qs.set('cursor', cursor)
      const res = await api<AuditLogResponse>(`${AUDIT_PATH}?${qs.toString()}`, { signal: abort.signal })
      if (abort.signal.aborted) return
      setEntries(prev => (cursor ? [...prev, ...res.entries] : res.entries))
      setNextCursor(res.nextCursor)
    } catch (err) {
      if (!abort.signal.aborted) {
        setError(err instanceof ApiError ? err.message : msg('Failed to load audit log.'))
      }
    } finally {
      if (!abort.signal.aborted) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [canReadAudit, actionFilter, targetTypeFilter, targetIdFilter])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadEntries(null) })
    return () => {
      active = false
      loadAbortRef.current?.abort()
    }
  }, [loadEntries])

  return (
    <AppFrame
      topbarLeft={<strong>{msg('Audit Log')}</strong>}
      topbarRight={
        <Button size="sm" icon="refresh" busy={loading} disabled={loadingMore || !canReadAudit} onClick={() => loadEntries(null)}>
          {msg('Refresh')}</Button>
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <h1>{msg('Security & Administration Audit Log')}</h1>
              <p className="fl-muted fl-small">
                {msg('Append-only record of authentication, impersonation, RBAC mutations, token lifecycle, share links, and destructive document actions.')}</p>
            </div>
            <div className="fl-row" style={{ flexWrap: 'wrap' }}>
              <select
                aria-label={msg('Filter by event category')}
                className="fl-select"
                style={{ width: 220 }}
                value={actionFilter}
                onChange={e => setActionFilter(e.target.value)}
              >
                {ACTION_FILTERS.map(f => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
              </select>
              <select
                aria-label={msg('Filter by target type')}
                className="fl-select"
                style={{ width: 155 }}
                value={targetTypeFilter}
                onChange={e => setTargetTypeFilter(e.target.value)}
              >
                <option value="">{msg('All target types')}</option>
                <option value="User">{msg('User')}</option>
                <option value="Document">{msg('Document')}</option>
                <option value="Space">{msg('Space')}</option>
                <option value="Binding">{msg('Binding')}</option>
                <option value="Role">{msg('Role')}</option>
                <option value="Group">{msg('Group')}</option>
                <option value="OrgNode">{msg('Organization Node')}</option>
                <option value="ShareLink">{msg('Share link')}</option>
                <option value="PersonalAccessToken">{msg('Token')}</option>
              </select>
              <input
                aria-label={msg('Filter by target ID')}
                className="fl-input"
                style={{ width: 190 }}
                placeholder={msg('Target ID…')}
                value={targetIdFilter}
                onChange={e => setTargetIdFilter(e.target.value)}
              />
            </div>
          </div>

          {!canReadAudit ? (
            <EmptyState icon="lock" title={msg('Audit Log access denied')} description={msg('Requires global audit.read capability.')} />
          ) : (
            <>
              {error && <Alert tone="danger">{error}</Alert>}

              {loading ? (
                <LoadingStatus>{msg('Loading audit log…')}</LoadingStatus>
              ) : error && entries.length === 0 ? null : entries.length === 0 ? (
                <EmptyState icon="history" title={msg('No audit events found')} description={msg('Try clearing the category filter or perform an audited action.')} />
              ) : (
                <>
                  <div className="fl-table-wrap">
                    <table className="fl-table">
                      <thead>
                        <tr>
                          <th>{msg('Time')}</th>
                          <th>{msg('Action')}</th>
                          <th>{msg('Actor')}</th>
                          <th>{msg('Target')}</th>
                          <th>IP</th>
                          <th className="fl-table__actions" style={{ width: 90 }}>{msg('Details')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entries.map(entry => {
                          const hasPayload = entry.before !== null || entry.after !== null
                          const expanded = expandedId === entry.id
                          return (
                            <Fragment key={entry.id}>
                              <tr>
                                <td className="fl-small fl-muted" title={formatDateTime(entry.createdAt)}>
                                  {formatRelativeTime(entry.createdAt)}
                                </td>
                                <td>
                                  <Badge tone={actionTone(entry.action)}>{entry.action}</Badge>
                                </td>
                                <td className="fl-small">
                                  {entry.actor ? (
                                    <span>
                                      <strong>{entry.actor.name}</strong>{' '}
                                      <span className="fl-faint">@{entry.actor.username}</span>
                                    </span>
                                  ) : (
                                    <span className="fl-faint">{entry.actorType}</span>
                                  )}
                                  {entry.impersonator && (
                                    <div className="fl-faint" style={{ fontSize: '0.73rem' }}>
                                      {msg('impersonated by @')}{entry.impersonator.username}
                                    </div>
                                  )}
                                </td>
                                <td className="fl-small">
                                  <span>{entry.targetType}</span>
                                  {entry.targetId && (
                                    <> <code style={{ fontSize: '0.74rem' }}>{entry.targetId.slice(0, 12)}</code></>
                                  )}
                                </td>
                                <td className="fl-small fl-faint">{entry.ip ?? '—'}</td>
                                <td className="fl-table__actions">
                                  {hasPayload && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setExpandedId(expanded ? null : entry.id)}
                                    >
                                      {expanded ? msg('Hide') : msg('Diff')}
                                    </Button>
                                  )}
                                </td>
                              </tr>
                              {expanded && hasPayload && (
                                <tr key={`${entry.id}-detail`}>
                                  <td colSpan={6} style={{ background: 'var(--fl-bg-subtle)' }}>
                                    <div style={{ display: 'grid', gridTemplateColumns: entry.before !== null && entry.after !== null ? '1fr 1fr' : '1fr', gap: 12 }}>
                                      {entry.before !== null && (
                                        <div>
                                          <div className="fl-faint" style={{ fontSize: '0.74rem', marginBottom: 4 }}>{msg('BEFORE')}</div>
                                          <pre style={{ margin: 0, fontSize: '0.76rem', overflowX: 'auto' }}>
                                            {JSON.stringify(entry.before, null, 2)}
                                          </pre>
                                        </div>
                                      )}
                                      {entry.after !== null && (
                                        <div>
                                          <div className="fl-faint" style={{ fontSize: '0.74rem', marginBottom: 4 }}>{msg('AFTER')}</div>
                                          <pre style={{ margin: 0, fontSize: '0.76rem', overflowX: 'auto' }}>
                                            {JSON.stringify(entry.after, null, 2)}
                                          </pre>
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>

                  {nextCursor && (
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                      <Button busy={loadingMore} onClick={() => loadEntries(nextCursor)}>
                        {msg('Load older events')}</Button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </AppFrame>
  )
}
