import { useCallback, useEffect, useState } from 'react'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { BINDINGS_PATH, PEOPLE_PATH, ROLES_PATH, type BindingView, type PersonLookupItem, type RoleView } from '#shared/access.ts'
import { docSharesPath, type CreatedShareLinkResponse, type ShareLinkRole, type ShareLinkScope, type ShareLinkView } from '#shared/documents.ts'
import { api, ApiError } from '../api.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Alert, Badge, Button, confirm, CopyButton, Field, Modal, QRCode, Tabs } from '../ui/index.ts'

export function ShareModal({
  open,
  onClose,
  documentId,
  documentTitle,
  canShare,
  canManageAccess,
}: {
  open: boolean
  onClose: () => void
  documentId: string
  documentTitle: string
  canShare: boolean
  canManageAccess: boolean
}) {
  const { canGlobal } = useSession()
  const showPeople = canGlobal('role.read') && canGlobal('people.read')
  const [tab, setTab] = useState<'people' | 'links'>('people')
  const [bindings, setBindings] = useState<BindingView[]>([])
  const [docRoles, setDocRoles] = useState<RoleView[]>([])
  const [peopleQuery, setPeopleQuery] = useState('')
  const [people, setPeople] = useState<PersonLookupItem[]>([])
  const [selectedPerson, setSelectedPerson] = useState<PersonLookupItem | null>(null)
  const [selectedRoleId, setSelectedRoleId] = useState('')

  const [links, setLinks] = useState<ShareLinkView[]>([])
  const [newRole, setNewRole] = useState<ShareLinkRole>('viewer')
  const [newScope, setNewScope] = useState<ShareLinkScope>('anyone')
  const [newPassword, setNewPassword] = useState('')
  const [newExpires, setNewExpires] = useState<string>('30')
  const [allowExport, setAllowExport] = useState(true)
  const [justCreated, setJustCreated] = useState<CreatedShareLinkResponse | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const loadData = useCallback(async (signal?: AbortSignal) => {
    if (!open) return
    setModalError(null)
    if (showPeople && canManageAccess) {
      const [bRes, rRes] = await Promise.all([
        api<{ bindings: BindingView[] }>(`${BINDINGS_PATH}?kind=document&targetId=${encodeURIComponent(documentId)}`, { signal }).catch(() => ({ bindings: [] })),
        api<{ roles: RoleView[] }>(ROLES_PATH, { signal }).catch(() => ({ roles: [] })),
      ])
      if (signal?.aborted) return
      setBindings(bRes.bindings)
      const filtered = rRes.roles.filter(r => r.scope === 'document')
      setDocRoles(filtered)
      setSelectedRoleId(prev => prev || filtered[0]?.id || '')
    }
    if (canShare) {
      const lRes = await api<{ links: ShareLinkView[] }>(docSharesPath(documentId), { signal }).catch(() => ({ links: [] }))
      if (signal?.aborted) return
      setLinks(lRes.links)
    }
  }, [open, showPeople, canManageAccess, canShare, documentId])

  const handleClose = () => {
    setJustCreated(null)
    setModalError(null)
    setPeopleQuery('')
    setSelectedPerson(null)
    onClose()
  }

  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void loadData(abort.signal) })
    return () => abort.abort()
  }, [open, loadData])

  useEffect(() => {
    if (!open || !peopleQuery.trim()) return
    const abort = new AbortController()
    const t = setTimeout(() => {
      void api<{ items: PersonLookupItem[] }>(`${PEOPLE_PATH}?q=${encodeURIComponent(peopleQuery)}`, { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setPeople(res.items) })
        .catch(() => { if (!abort.signal.aborted) setPeople([]) })
    }, 150)
    return () => {
      clearTimeout(t)
      abort.abort()
    }
  }, [open, peopleQuery])

  const visiblePeople = peopleQuery.trim() ? people : []

  const grantBinding = async () => {
    if (!selectedPerson || !selectedRoleId) return
    setBusy(true)
    setModalError(null)
    try {
      await api(BINDINGS_PATH, {
        method: 'POST',
        body: {
          subject: selectedPerson.kind === 'user' ? { type: 'user', id: selectedPerson.id } : { type: 'group', id: selectedPerson.id },
          roleId: selectedRoleId,
          scope: { kind: 'document', documentId },
        },
      })
      notify.success(`Granted access to ${selectedPerson.name}`)
      setSelectedPerson(null)
      setPeopleQuery('')
      await loadData()
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Failed to grant access.')
    } finally {
      setBusy(false)
    }
  }

  const createLink = async () => {
    const trimmedPw = newPassword.trim()
    if (trimmedPw && trimmedPw.length < 8) {
      setModalError('Share link password must be at least 8 characters.')
      return
    }
    setBusy(true)
    setModalError(null)
    try {
      const res = await api<CreatedShareLinkResponse>(docSharesPath(documentId), {
        method: 'POST',
        body: {
          role: newRole,
          accessScope: newScope,
          password: trimmedPw || null,
          allowExport,
          expiresInDays: newExpires === 'never' ? null : Number(newExpires),
        },
      })
      setJustCreated(res)
      setNewPassword('')
      notify.success('Share link created')
      await loadData()
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Failed to create share link.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={handleClose} title={`Share "${documentTitle}"`} wide>
      {showPeople && <Tabs<'people' | 'links'>
        value={tab}
        onChange={next => {
          setModalError(null)
          setTab(next)
        }}
        ariaLabel="Share options"
        items={[
          { value: 'people', label: 'People & Groups (RBAC)' },
          { value: 'links', label: 'Share Links', count: links.length },
        ]}
      />}

      {modalError && <Alert tone="danger">{modalError}</Alert>}

      {showPeople && tab === 'people' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {canManageAccess ? (
            <div className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px auto', gap: 8, alignItems: 'end' }}>
                <Field label="Add person or group">
                  <input
                    className="fl-input"
                    placeholder="Search by name, username, or group…"
                    value={selectedPerson ? selectedPerson.name : peopleQuery}
                    onChange={e => {
                      setSelectedPerson(null)
                      setPeopleQuery(e.target.value)
                    }}
                  />
                </Field>
                <Field label="Role">
                  <select className="fl-select" value={selectedRoleId} onChange={e => setSelectedRoleId(e.target.value)}>
                    {docRoles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </Field>
                <Button variant="primary" disabled={!selectedPerson || !selectedRoleId} busy={busy} onClick={() => void grantBinding()}>
                  Grant
                </Button>
              </div>
              {visiblePeople.length > 0 && !selectedPerson && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                  {visiblePeople.map(item => (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      className="fl-menu__item"
                      onClick={() => setSelectedPerson(item)}
                    >
                      <Badge tone={item.kind === 'group' ? 'accent' : 'neutral'}>{item.kind}</Badge>
                      <strong>{item.name}</strong>
                      <span className="fl-faint fl-small">{item.subtitle}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="fl-muted fl-small">You do not have permission to edit direct document bindings.</p>
          )}

          <div className="fl-table-wrap">
            <table className="fl-table">
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Role</th>
                  <th>Source</th>
                  <th className="fl-table__actions" style={{ width: 90 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {bindings.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="fl-muted">No bindings found for this document.</td>
                  </tr>
                ) : (
                  bindings.map(b => (
                    <tr key={b.id}>
                      <td>
                        {b.subject.type === 'anyone'
                          ? 'Anyone'
                          : b.subject.type === 'group'
                            ? `Group: ${b.subject.name}`
                            : `${b.subject.name} (@${b.subject.username})`}
                      </td>
                      <td><Badge tone="accent">{b.role.name}</Badge></td>
                      <td className="fl-small">
                        {b.inherited ? <Badge>Inherited · {b.scopeLabel}</Badge> : <Badge tone="success">Direct</Badge>}
                      </td>
                      <td className="fl-table__actions">
                        {canManageAccess && b.removable !== false && !b.inherited && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              const ok = await confirm({
                                title: 'Remove access',
                                message: `Remove ${b.role.name} binding from this document?`,
                                confirmLabel: 'Remove',
                                tone: 'danger',
                              })
                              if (!ok) return
                              try {
                                await api(`${BINDINGS_PATH}/${b.id}`, { method: 'DELETE' })
                                notify.success('Binding removed')
                                await loadData()
                              } catch (err) {
                                setModalError(err instanceof ApiError ? err.message : 'Failed to remove binding.')
                              }
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {canShare && (
            <div className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="fl-grid-3">
                <Field label="Permission">
                  <select className="fl-select" value={newRole} onChange={e => setNewRole(e.target.value as ShareLinkRole)}>
                    <option value="viewer">Can view</option>
                    <option value="commenter">Can comment &amp; suggest</option>
                    <option value="editor">Can edit</option>
                  </select>
                </Field>
                <Field label="Who can use link">
                  <select className="fl-select" value={newScope} onChange={e => setNewScope(e.target.value as ShareLinkScope)}>
                    <option value="anyone">Anyone with link</option>
                    <option value="signed_in">Signed-in workspace members</option>
                  </select>
                </Field>
                <Field label="Expires">
                  <select className="fl-select" value={newExpires} onChange={e => setNewExpires(e.target.value)}>
                    <option value="7">7 days</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="never">Never</option>
                  </select>
                </Field>
              </div>
              <Field label="Optional password" hint="Minimum 8 characters if set.">
                <input
                  className="fl-input"
                  type="password"
                  placeholder="Leave empty for no password"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                />
              </Field>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.84rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={allowExport} onChange={e => setAllowExport(e.target.checked)} />
                  Allow Markdown / HTML export
                </label>
                <Button variant="primary" icon="link" busy={busy} onClick={() => void createLink()}>
                  Create link
                </Button>
              </div>
            </div>
          )}

          {justCreated && (
            <div className="fl-card" style={{ display: 'flex', gap: 16, alignItems: 'center', borderColor: 'var(--fl-accent)' }}>
              <QRCode value={justCreated.url} size={108} />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <strong>New share link ready (shown once):</strong>
                <code style={{ wordBreak: 'break-all', fontSize: '0.8rem' }}>{justCreated.url}</code>
                <div><CopyButton value={justCreated.url} label="Copy share URL" /></div>
              </div>
            </div>
          )}

          <div className="fl-table-wrap">
            <table className="fl-table">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Access</th>
                  <th>Protection</th>
                  <th>Expires</th>
                  <th className="fl-table__actions" style={{ width: 90 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {links.length === 0 ? (
                  <tr><td colSpan={5} className="fl-muted">No active share links for this document.</td></tr>
                ) : (
                  links.map(link => (
                    <tr key={link.id}>
                      <td><code>{link.tokenPreview}</code></td>
                      <td>
                        <Badge tone="accent">{link.role}</Badge>{' '}
                        <Badge>{link.accessScope === 'anyone' ? 'Public link' : 'Signed-in'}</Badge>
                      </td>
                      <td>{link.hasPassword ? <Badge tone="warning">Password</Badge> : <span className="fl-faint">None</span>}</td>
                      <td className="fl-small">{link.expiresAt ? formatDateTime(link.expiresAt) : 'Never'}</td>
                      <td className="fl-table__actions">
                        {canShare && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              const ok = await confirm({
                                title: 'Revoke share link',
                                message: `Revoke share link ${link.tokenPreview}? Active viewers on this link will be disconnected immediately.`,
                                confirmLabel: 'Revoke',
                                tone: 'danger',
                              })
                              if (!ok) return
                              try {
                                await api(`${docSharesPath(documentId)}/${link.id}`, { method: 'DELETE' })
                                notify.success('Share link revoked')
                                await loadData()
                              } catch (err) {
                                setModalError(err instanceof ApiError ? err.message : 'Failed to revoke share link.')
                              }
                            }}
                          >
                            Revoke
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  )
}
