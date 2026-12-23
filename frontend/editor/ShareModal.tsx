import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { BINDINGS_PATH, PEOPLE_PATH, ROLES_PATH, type BindingView, type PersonLookupItem, type RoleView } from '#shared/access.ts'
import { docSharesPath, type CreatedShareLinkResponse, type ShareLinkRole, type ShareLinkScope, type ShareLinkView } from '#shared/documents.ts'
import { api } from '../api.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Badge, Button, CopyButton, Field, Modal, QRCode } from '../ui/index.ts'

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
  const [busy, setBusy] = useState(false)

  const loadData = useCallback(async () => {
    if (!open) return
    if (canManageAccess) {
      const [bRes, rRes] = await Promise.all([
        api<{ bindings: BindingView[] }>(`${BINDINGS_PATH}?kind=document&targetId=${encodeURIComponent(documentId)}`).catch(() => ({ bindings: [] })),
        api<{ roles: RoleView[] }>(ROLES_PATH).catch(() => ({ roles: [] })),
      ])
      setBindings(bRes.bindings)
      const filtered = rRes.roles.filter(r => r.scope === 'document')
      setDocRoles(filtered)
      if (!selectedRoleId && filtered[0]) setSelectedRoleId(filtered[0].id)
    }
    if (canShare) {
      const lRes = await api<{ links: ShareLinkView[] }>(docSharesPath(documentId)).catch(() => ({ links: [] }))
      setLinks(lRes.links)
    }
  }, [open, canManageAccess, canShare, documentId, selectedRoleId])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadData() })
    return () => { active = false }
  }, [loadData])

  useEffect(() => {
    if (!open || !peopleQuery.trim()) return
    const t = setTimeout(() => {
      void api<{ items: PersonLookupItem[] }>(`${PEOPLE_PATH}?q=${encodeURIComponent(peopleQuery)}`)
        .then(res => setPeople(res.items))
        .catch(() => setPeople([]))
    }, 150)
    return () => clearTimeout(t)
  }, [open, peopleQuery])

  const grantBinding = async () => {
    if (!selectedPerson || !selectedRoleId) return
    setBusy(true)
    try {
      await api(BINDINGS_PATH, {
        method: 'POST',
        body: {
          subject: selectedPerson.kind === 'user' ? { type: 'user', id: selectedPerson.id } : { type: 'group', id: selectedPerson.id },
          roleId: selectedRoleId,
          scope: { kind: 'document', documentId },
        },
      })
      toast.success(`Granted access to ${selectedPerson.name}`)
      setSelectedPerson(null)
      setPeopleQuery('')
      await loadData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to grant access')
    } finally {
      setBusy(false)
    }
  }

  const createLink = async () => {
    setBusy(true)
    try {
      const res = await api<CreatedShareLinkResponse>(docSharesPath(documentId), {
        method: 'POST',
        body: {
          role: newRole,
          accessScope: newScope,
          password: newPassword.trim() || null,
          allowExport,
          expiresInDays: newExpires === 'never' ? null : Number(newExpires),
        },
      })
      setJustCreated(res)
      setNewPassword('')
      toast.success('Share link created')
      await loadData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create share link')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Share "${documentTitle}"`} wide>
      <div className="fl-tabs">
        <button type="button" className="fl-tabs__btn" aria-selected={tab === 'people'} onClick={() => setTab('people')}>
          People &amp; Groups (RBAC)
        </button>
        <button type="button" className="fl-tabs__btn" aria-selected={tab === 'links'} onClick={() => setTab('links')}>
          Share Links ({links.length})
        </button>
      </div>

      {tab === 'people' ? (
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
              {people.length > 0 && !selectedPerson && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                  {people.map(item => (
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
                  <th style={{ width: 90 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {bindings.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="fl-muted">No direct document overrides (inherits from Space &amp; Organization permissions).</td>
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
                      <td>
                        {canManageAccess && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              await api(`${BINDINGS_PATH}/${b.id}`, { method: 'DELETE' })
                              toast.success('Binding removed')
                              await loadData()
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
            <div className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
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
              <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <Field label="Optional password">
                    <input
                      className="fl-input"
                      type="password"
                      placeholder="Leave empty for no password"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                    />
                  </Field>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 31, fontSize: '0.84rem' }}>
                  <input type="checkbox" checked={allowExport} onChange={e => setAllowExport(e.target.checked)} />
                  Allow export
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
                  <th style={{ width: 90 }}>Action</th>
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
                      <td>
                        {canShare && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              await api(`${docSharesPath(documentId)}/${link.id}`, { method: 'DELETE' })
                              toast.success('Share link revoked')
                              await loadData()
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
