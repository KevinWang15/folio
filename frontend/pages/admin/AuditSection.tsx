import { msg } from '../../i18n/messages.ts'
import { Fragment, useState } from 'react'
import { AUDIT_PATH, type AuditCategory, type AuditLogResponse, type AuditTargetType } from '#shared/audit.ts'
import { api } from '../../api.ts'
import { useResource } from '../../lib/useResource.ts'
import { formatDateTime, formatRelativeTime } from '../../lib/utils.ts'
import { Badge, Button, EmptyState, Select, TextInput } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'
import { AUDIT_ACTION_LABELS } from './auditLabels.ts'

function categoryLabels(): Record<AuditCategory, string> {
  return {
    auth: msg('Authentication & impersonation'),
    user: msg('User accounts & admin'),
    rbac: msg('Roles, groups & bindings'),
    org: msg('Organization hierarchy'),
    document: msg('Documents, versions & shares'),
    space: msg('Spaces'),
    token: msg('Personal access tokens'),
    settings: msg('Settings'),
    ai: msg('AI credentials'),
  }
}

// Names for what an entry is about, in the order the target filter lists them.
const TARGET_TYPES: Record<AuditTargetType, string> = {
  get User() { return msg('User') },
  get Document() { return msg('Document') },
  get Space() { return msg('Space') },
  get Binding() { return msg('Binding') },
  get Role() { return msg('Role') },
  get Group() { return msg('Group') },
  get OrgNode() { return msg('Organization node') },
  get ShareLink() { return msg('Share link') },
  get Invitation() { return msg('Invitation') },
  get PersonalAccessToken() { return msg('Token') },
  get UserAiKey() { return msg('AI key') },
  get Settings() { return msg('Settings') },
}

function actionTone(action: string): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  if (action.includes('fail') || action.includes('delete') || action.includes('revoke') || action.includes('purge')) return 'danger'
  if (action.includes('impersonate') || action.includes('admin') || action.includes('restore')) return 'warning'
  if (action.includes('create') || action.includes('login')) return 'success'
  return 'accent'
}

export function AuditSection() {
  const [actionFilter, setActionFilter] = useState('')
  const [targetTypeFilter, setTargetTypeFilter] = useState('')
  const [targetIdFilter, setTargetIdFilter] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const qs = new URLSearchParams({ limit: '50' })
  if (actionFilter) qs.set('action', actionFilter)
  if (targetTypeFilter) qs.set('targetType', targetTypeFilter)
  if (targetIdFilter.trim()) qs.set('targetId', targetIdFilter.trim())
  const path = `${AUDIT_PATH}?${qs}`
  const first = useResource<AuditLogResponse>(path, { failure: msg('Failed to load audit log.') })
  // Older pages, for the first page they continue.
  const [older, setOlder] = useState<{ path: string } & AuditLogResponse>()
  const more = older?.path === path ? older : undefined
  const entries = [...first.data?.entries ?? [], ...more?.entries ?? []]
  const nextCursor = more ? more.nextCursor : first.data?.nextCursor

  const loadOlder = async (cursor: string) => {
    const page = await api<AuditLogResponse>(`${path}&cursor=${encodeURIComponent(cursor)}`)
    setOlder(prev => ({ path, entries: [...prev?.path === path ? prev.entries : [], ...page.entries], nextCursor: page.nextCursor }))
  }
  const refresh = () => {
    setOlder(undefined)
    first.reload()
  }

  return (
    <PageSection
      title={msg('Audit log')}
      description={msg('Append-only record of authentication, impersonation, RBAC mutations, token lifecycle, share links, and destructive document actions.')}
      actions={<Button size="sm" icon="refresh" onClick={refresh}>{msg('Refresh')}</Button>}
    >
      <div className="fl-sections__toolbar">
        <div className="fl-row fl-audit-filters">
          <Select
            aria-label={msg('Filter by event category')}
            className="fl-audit-filters__category"
            value={actionFilter}
            onChange={e => setActionFilter(e.target.value)}
          >
            <option value="">{msg('All events')}</option>
            {Object.entries(categoryLabels()).map(([key, label]) => (
              <option key={key} value={key + '.'}>{label}</option>
            ))}
          </Select>
          <Select
            aria-label={msg('Filter by target type')}
            className="fl-audit-filters__type"
            value={targetTypeFilter}
            onChange={e => setTargetTypeFilter(e.target.value)}
          >
            <option value="">{msg('All target types')}</option>
            {Object.entries(TARGET_TYPES).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
          </Select>
          <TextInput
            aria-label={msg('Filter by target ID')}
            className="fl-audit-filters__target"
            placeholder={msg('Target ID…')}
            value={targetIdFilter}
            onChange={e => setTargetIdFilter(e.target.value)}
          />
        </div>
      </div>

      <Loaded error={first.error} loading={!first.data} retry={first.reload} label={msg('Loading audit log…')}>{() => !entries.length ? (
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
                  <th className="fl-table__actions fl-audit__details-col">{msg('Details')}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(entry => {
                  const hasPayload = entry.before !== null || entry.after !== null
                  const expanded = expandedId === entry.id
                  return (
                    <Fragment key={entry.id}>
                      <tr>
                        <td className="fl-small fl-muted fl-nowrap" title={formatDateTime(entry.createdAt)}>
                          {formatRelativeTime(entry.createdAt)}
                        </td>
                        <td>
                          <span title={entry.action}><Badge tone={actionTone(entry.action)}>{AUDIT_ACTION_LABELS[entry.action]}</Badge></span>
                        </td>
                        <td className="fl-small fl-selectable">
                          {entry.actor ? (
                            <span>
                              <strong>{entry.actor.name}</strong>{' '}
                              <span className="fl-faint">@{entry.actor.username}</span>
                            </span>
                          ) : (
                            <span className="fl-faint">{entry.actorType}</span>
                          )}
                          {entry.impersonator && (
                            <div className="fl-faint fl-audit__note">
                              {msg('impersonated by @{username}', { username: entry.impersonator.username })}
                            </div>
                          )}
                        </td>
                        <td className="fl-small">
                          <span>{TARGET_TYPES[entry.targetType]}</span>
                          {entry.targetId && (
                            <> <code className="fl-audit__id">{entry.targetId.slice(0, 12)}</code></>
                          )}
                        </td>
                        <td className="fl-small fl-faint fl-selectable">{entry.ip ?? '—'}</td>
                        <td className="fl-table__actions">
                          {hasPayload && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setExpandedId(expanded ? null : entry.id)}
                            >
                              {expanded ? msg('Hide') : msg('Details')}
                            </Button>
                          )}
                        </td>
                      </tr>
                      {expanded && hasPayload && (
                        <tr key={`${entry.id}-detail`}>
                          <td colSpan={6} className="fl-audit__detail">
                            <div className="fl-audit__states">
                              {entry.before !== null && (
                                <div>
                                  <div className="fl-audit__state-label">{msg('Before')}</div>
                                  <pre>
                                    {JSON.stringify(entry.before, null, 2)}
                                  </pre>
                                </div>
                              )}
                              {entry.after !== null && (
                                <div>
                                  <div className="fl-audit__state-label">{msg('After')}</div>
                                  <pre>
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
            <div className="fl-audit__more">
              <Button onClick={() => loadOlder(nextCursor)}>{msg('Load older events')}</Button>
            </div>
          )}
        </>
      )}</Loaded>
    </PageSection>
  )
}
