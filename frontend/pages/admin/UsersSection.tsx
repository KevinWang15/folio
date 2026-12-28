import { msg } from '../../i18n/messages.ts'
import { useMemo, useState } from 'react'
import { ORG_PATH, USERS_PATH, type ManagedUserView, type OrgTreeView } from '#shared/access.ts'
import { api, ApiError } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { formatRelativeTime } from '../../lib/utils.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, confirm, EmptyState, Field, MenuButton, Modal, SearchField } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'

export function UsersSection() {
  const { session, impersonate, canGlobal } = useSession()
  const users = useResource<{ users: ManagedUserView[] }>(USERS_PATH)
  const org = useResource<OrgTreeView>(ORG_PATH)
  const orgTree = org.data ?? null
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ManagedUserView | null>(null)
  const canImpersonate = canGlobal('user.impersonate') && !session?.impersonator
  const canWrite = canGlobal('user.write')
  const all = useMemo(() => users.data?.users ?? [], [users.data])
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return all
    return all.filter(u => [u.name, u.username, u.email ?? '', u.orgPath.join(' / ')].some(text => text.toLowerCase().includes(q)))
  }, [all, search])

  const handleImpersonate = async (user: ManagedUserView) => {
    const ok = await confirm({
      title: msg('Impersonate {name}?', { name: user.name }),
      message: msg('Your session will reload acting as @{username}. All actions are audited under your real identity.', { username: user.username }),
      confirmLabel: msg('Impersonate'),
    })
    if (!ok) return
    try {
      await impersonate(user.id)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Could not impersonate user'))
    }
  }

  const toggleAdmin = async (user: ManagedUserView) => {
    const ok = await confirm({
      title: user.isFullAdmin ? msg('Demote {name}?', { name: user.name }) : msg('Promote {name} to Full Admin?', { name: user.name }),
      message: user.isFullAdmin
        ? msg('Revoke Full Admin privileges from @{username}? Their Personal Space ownership will be preserved.', { username: user.username })
        : msg('Grant Full Admin capabilities across global and root organization scopes to @{username}?', { username: user.username }),
      confirmLabel: user.isFullAdmin ? msg('Demote') : msg('Make admin'),
      tone: user.isFullAdmin ? 'danger' : 'default',
    })
    if (!ok) return
    try {
      await api(`${USERS_PATH}/${user.id}/admin`, { method: 'PUT', body: { admin: !user.isFullAdmin } })
      notify.success(user.isFullAdmin ? msg('Revoked admin from {name}', { name: user.name }) : msg('Promoted {name} to full admin', { name: user.name }))
      users.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Failed to update admin status'))
    }
  }

  return (
    <PageSection
      title={msg('Users')}
      description={msg('Accounts, sign-in methods and sessions. Impersonation is audited under your own name.')}
      actions={canWrite && <Button size="sm" variant="primary" icon="plus" onClick={() => setCreating(true)}>{msg('New user')}</Button>}
    >
      <Loaded error={users.error} loading={!users.data} retry={users.reload}>{() => <>
        <div className="fl-sections__toolbar">
          <SearchField value={search} onChange={setSearch} placeholder={msg('Filter users by name, @username, email, or org…')} />
          <span className="fl-faint fl-small">{msg('{shown} of {total} users', { shown: filtered.length, total: all.length })}</span>
        </div>
        {!filtered.length ? <EmptyState icon="search" title={msg('No matching users')} /> : (
          <div className="fl-table-wrap">
            <table className="fl-table">
              <thead>
                <tr>
                  <th>{msg('User')}</th>
                  <th className="fl-hide-mobile">{msg('Organization')}</th>
                  <th className="fl-hide-mobile">{msg('Sign-in')}</th>
                  <th>{msg('Role')}</th>
                  <th className="fl-hide-mobile">{msg('Last active')}</th>
                  <th className="fl-table__actions"><span className="fl-sr-only">{msg('Actions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(user => (
                  <tr key={user.id} className={user.disabledAt ? 'is-disabled' : undefined}>
                    <td>
                      <div className="fl-sections__person">
                        <Avatar name={user.name} src={user.avatar} size={28} />
                        <div>
                          <strong>{user.name}</strong>
                          <span>
                            @{user.username}{user.email ? ` · ${user.email}` : ''}
                            {!!user.ownedDocCount && ' · ' + msg('{count, plural, one {# document} other {# documents}}', { count: user.ownedDocCount })}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="fl-small fl-hide-mobile">{user.orgPath.join(' / ')}</td>
                    <td className="fl-hide-mobile">
                      <div className="fl-badges">
                        {user.hasPassword && <Badge>{msg('Password')}</Badge>}
                        {user.hasOidc && <Badge tone="accent">SSO</Badge>}
                        {!!user.activeSessions && <Badge tone="success">{msg('{count} active', { count: user.activeSessions })}</Badge>}
                      </div>
                    </td>
                    <td>
                      <div className="fl-badges">
                        {user.disabledAt && <Badge tone="danger">{msg('Disabled')}</Badge>}
                        {user.isFullAdmin ? <Badge tone="warning">{msg('Full admin')}</Badge> : <Badge>{msg('Member')}</Badge>}
                      </div>
                    </td>
                    <td className="fl-small fl-muted fl-hide-mobile">{user.lastActiveAt ? formatRelativeTime(user.lastActiveAt) : msg('Never')}</td>
                    <td className="fl-table__actions">
                      <div className="fl-sections__row-actions">
                        {canWrite && <Button size="sm" variant="ghost" onClick={() => setEditing(user)}>{msg('Edit')}</Button>}
                        {user.id !== session?.user?.id && (canWrite || (canImpersonate && !user.disabledAt)) && (
                          <MenuButton size="sm" label={msg('Actions for {name}', { name: user.name })} actionKey={`user:${user.id}`} entries={[
                            ...(canImpersonate && !user.disabledAt ? [{
                              kind: 'item' as const, id: 'impersonate', icon: 'eye' as const, label: msg('Impersonate'),
                              onSelect: () => handleImpersonate(user),
                            }] : []),
                            ...(canWrite ? [{
                              kind: 'item' as const, id: 'admin', icon: 'shield' as const,
                              label: user.isFullAdmin ? msg('Demote') : msg('Make admin'),
                              onSelect: () => toggleAdmin(user),
                            }] : []),
                          ]} />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>}</Loaded>

      {creating && <CreateUserDialog orgTree={orgTree} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); users.reload() }} />}
      {editing && <EditUserDialog user={editing} users={all} orgTree={orgTree}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); users.reload() }} onChanged={users.reload} />}
    </PageSection>
  )
}

function OrgSelect({ orgTree, value, onChange }: { orgTree: OrgTreeView | null; value: string; onChange: (id: string) => void }) {
  if (!orgTree) return null
  return (
    <Field label={msg('Department / org node')}>
      <select className="fl-select" value={value || orgTree.rootId} onChange={e => onChange(e.target.value)}>
        {orgTree.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
      </select>
    </Field>
  )
}

function CreateUserDialog({ orgTree, onClose, onSaved }: { orgTree: OrgTreeView | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [orgNodeId, setOrgNodeId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    setError(null)
    if (password && password.length < 8) {
      setError(msg('Initial password must be at least 8 characters.'))
      return
    }
    try {
      await api(USERS_PATH, {
        method: 'POST',
        body: {
          name: name.trim(),
          username: username.trim(),
          ...(email.trim() && { email: email.trim() }),
          ...(password && { password }),
          ...((orgNodeId || orgTree?.rootId) && { orgNodeId: orgNodeId || orgTree?.rootId }),
        },
      })
      notify.success(msg('User account created'))
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Could not create user.'))
    }
  }
  return (
    <Modal open onClose={onClose} title={msg('Create user account')} footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" disabled={!name.trim() || !username.trim()} actionKey="new-user" onClick={submit}>{msg('Create user')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label={msg('Full name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} placeholder="Lin Mei" />
      </Field>
      <Field label={msg('Username')}>
        <input className="fl-input" value={username} onChange={e => setUsername(e.target.value)} placeholder="linmei" />
      </Field>
      <Field label={msg('Email (optional)')}>
        <input className="fl-input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="linmei@company.local" />
      </Field>
      <Field label={msg('Initial password (optional)')} hint={msg('At least 8 characters. Leave empty for single sign-on only.')}>
        <input className="fl-input" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
      </Field>
      <OrgSelect orgTree={orgTree} value={orgNodeId} onChange={setOrgNodeId} />
    </Modal>
  )
}

function EditUserDialog({ user, users, orgTree, onClose, onSaved, onChanged }: {
  user: ManagedUserView
  users: ManagedUserView[]
  orgTree: OrgTreeView | null
  onClose: () => void
  onSaved: () => void
  onChanged: () => void
}) {
  const { session } = useSession()
  const [name, setName] = useState(user.name)
  const [email, setEmail] = useState(user.email ?? '')
  const [orgNodeId, setOrgNodeId] = useState(user.orgNodeId)
  const [password, setPassword] = useState('')
  const [transferTo, setTransferTo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const key = `user:${user.id}`
  const self = user.id === session?.user?.id

  // Each account action confirms, calls the API, and either closes or refreshes the list.
  const act = async (options: {
    title: string; message: string; confirmLabel: string; danger?: boolean
    run: () => Promise<unknown>; done: string | ((result: unknown) => string); close?: boolean; failure: string
  }) => {
    if (!await confirm({ title: options.title, message: options.message, confirmLabel: options.confirmLabel, tone: options.danger ? 'danger' : undefined })) return
    try {
      const result = await options.run()
      notify.success(typeof options.done === 'function' ? options.done(result) : options.done)
      if (options.close) onSaved()
      else onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : options.failure)
    }
  }

  const save = async () => {
    if (!name.trim()) return
    setError(null)
    if (password && password.length < 8) {
      setError(msg('Replacement password must be at least 8 characters.'))
      return
    }
    try {
      await api(`${USERS_PATH}/${user.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          email: email.trim() || null,
          ...(orgNodeId && { orgNodeId }),
          ...(password && { password }),
        },
      })
      notify.success(msg('User account updated'))
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Could not update user.'))
    }
  }

  const recipient = users.find(u => u.id === transferTo)
  return (
    <Modal open onClose={onClose} title={msg('Edit user: @{username}', { username: user.username })} footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" disabled={!name.trim()} actionKey={key} onClick={save}>{msg('Save changes')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label={msg('Full name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label={msg('Email')}>
        <input className="fl-input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="user@company.local" />
      </Field>
      <OrgSelect orgTree={orgTree} value={orgNodeId} onChange={setOrgNodeId} />
      <Field label={msg('Set or reset password (optional)')} hint={msg('Leave empty to keep current password. Minimum 8 characters.')}>
        <input className="fl-input" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
      </Field>

      <div className="fl-sections__danger">
        {!self && !!user.ownedDocCount && (
          <Field label={msg('Transfer owned documents ({count})', { count: user.ownedDocCount })}>
            <div className="fl-row">
              <select aria-label={msg('New document owner')} className="fl-select" value={transferTo} onChange={e => setTransferTo(e.target.value)}>
                <option value="">{msg('Select new owner…')}</option>
                {users.filter(u => u.id !== user.id && !u.disabledAt).map(u => <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>)}
              </select>
              <Button disabled={!recipient} actionKey={key} onClick={() => recipient && act({
                title: msg('Transfer document ownership'),
                message: msg('Transfer {count, plural, one {# document} other {all # documents}} from @{owner} to @{recipient}?', {
                  count: user.ownedDocCount ?? 0, owner: user.username, recipient: recipient.username,
                }),
                confirmLabel: msg('Transfer ownership'),
                run: () => api<{ transferredDocuments: number }>(`${USERS_PATH}/${user.id}/transfer-ownership`, { method: 'POST', body: { toUserId: recipient.id } }),
                done: result => msg('Transferred {count, plural, one {# document} other {# documents}}', { count: (result as { transferredDocuments: number }).transferredDocuments }),
                close: true, failure: msg('Ownership transfer failed.'),
              })}>{msg('Transfer')}</Button>
            </div>
          </Field>
        )}
        <div className="fl-row fl-row--wrap">
          <Button size="sm" actionKey={key} onClick={() => act({
            title: msg('Revoke all sessions'),
            message: msg('Sign out all active browser sessions and WebSockets for @{username}?', { username: user.username }),
            confirmLabel: msg('Revoke sessions'), danger: true,
            run: () => api(`${USERS_PATH}/${user.id}/revoke-sessions`, { method: 'POST' }),
            done: msg('Active sessions revoked'), failure: msg('Failed to revoke sessions.'),
          })}>{msg('Revoke sessions ({count})', { count: user.activeSessions ?? 0 })}</Button>
          {user.hasPassword && user.hasOidc && (
            <Button size="sm" actionKey={key} onClick={() => act({
              title: msg('Remove local password'),
              message: msg('Disable password login for @{username}? They will still be able to sign in via SSO.', { username: user.username }),
              confirmLabel: msg('Remove password'), danger: true,
              run: () => api(`${USERS_PATH}/${user.id}/password`, { method: 'DELETE' }),
              done: msg('Local password removed'), close: true, failure: msg('Failed to remove password.'),
            })}>{msg('Remove password')}</Button>
          )}
          {!self && (
            <Button size="sm" variant={user.disabledAt ? 'default' : 'danger'} actionKey={key} onClick={() => act(user.disabledAt ? {
              title: msg('Re-enable user account'),
              message: msg('Re-enable @{username} so they can sign in again?', { username: user.username }),
              confirmLabel: msg('Re-enable account'),
              run: () => api(`${USERS_PATH}/${user.id}/status`, { method: 'PATCH', body: { disabled: false } }),
              done: msg('Re-enabled @{username}', { username: user.username }), close: true, failure: msg('Could not update account status.'),
            } : {
              title: msg('Disable user account'),
              message: msg('Disable @{username}? This immediately revokes all sessions, PATs, and sign-in access while preserving authored documents.', { username: user.username }),
              confirmLabel: msg('Disable account'), danger: true,
              run: () => api(`${USERS_PATH}/${user.id}/status`, { method: 'PATCH', body: { disabled: true } }),
              done: msg('Disabled @{username}', { username: user.username }), close: true, failure: msg('Could not update account status.'),
            })}>{user.disabledAt ? msg('Re-enable account') : msg('Disable account')}</Button>
          )}
          {!self && (
            <Button size="sm" variant="danger" actionKey={key} onClick={() => act({
              title: msg('Delete user account'),
              message: msg('Permanently delete user @{username}? This cannot be undone.', { username: user.username }),
              confirmLabel: msg('Delete user'), danger: true,
              run: () => api(`${USERS_PATH}/${user.id}`, { method: 'DELETE' }),
              done: msg('Deleted @{username}', { username: user.username }), close: true, failure: msg('Could not delete user.'),
            })}>{msg('Delete user')}</Button>
          )}
        </div>
      </div>
    </Modal>
  )
}
