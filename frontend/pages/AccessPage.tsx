import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import {
  BINDINGS_PATH,
  EXPLAIN_PATH,
  GROUPS_PATH,
  ORG_PATH,
  ROLES_PATH,
  USERS_PATH,
  type BindingView,
  type ExplainResponse,
  type GroupView,
  type ManagedUserView,
  type NewBinding,
  type OrgTreeView,
  type RoleView,
} from '#shared/access.ts'
import {
  ALL_CAPABILITIES,
  BINDABLE_AT,
  ORG_REACHES,
  conditionsForCapability,
  ofScope,
  type BindingScope,
  type Capability,
  type CapabilityScope,
  type ConditionType,
  type OrgReach,
} from '#shared/capabilities.ts'
import { api } from '../api.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, EmptyState, Field, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

type TabKey = 'users' | 'roles' | 'bindings' | 'explain'

const SCOPE_LABELS: Record<CapabilityScope, string> = {
  global: 'Global',
  organization: 'Organization',
  space: 'Space',
  document: 'Document',
}

export function AccessPage() {
  const navigate = useNavigate()
  const { session, impersonate, canGlobal } = useSession()
  const { spaces } = useWorkspace()

  const [tab, setTab] = useState<TabKey>('users')
  const [users, setUsers] = useState<ManagedUserView[]>([])
  const [roles, setRoles] = useState<RoleView[]>([])
  const [groups, setGroups] = useState<GroupView[]>([])
  const [bindings, setBindings] = useState<BindingView[]>([])
  const [orgTree, setOrgTree] = useState<OrgTreeView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Create User modal state
  const [userModal, setUserModal] = useState(false)
  const [newUserName, setNewUserName] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserPassword, setNewUserPassword] = useState('')
  const [newUserOrg, setNewUserOrg] = useState('')

  // Create Role modal state
  const [roleModal, setRoleModal] = useState(false)
  const [roleName, setRoleName] = useState('')
  const [roleDesc, setRoleDesc] = useState('')
  const [roleScopeChoice, setRoleScopeChoice] = useState<CapabilityScope>('document')
  const [selectedCaps, setSelectedCaps] = useState<Record<string, ConditionType[]>>({})

  // Create Binding modal state
  const [bindingModal, setBindingModal] = useState(false)
  const [subType, setSubType] = useState<'user' | 'group' | 'anyone'>('user')
  const [subId, setSubId] = useState('')
  const [bindRoleId, setBindRoleId] = useState('')
  const [bindScopeKind, setBindScopeKind] = useState<BindingScope['kind']>('global')
  const [bindOrgId, setBindOrgId] = useState('')
  const [bindReach, setBindReach] = useState<OrgReach>('descendants')
  const [bindSpaceId, setBindSpaceId] = useState('')
  const [bindDocId, setBindDocId] = useState('')

  // Explain Access state
  const [expUserId, setExpUserId] = useState('')
  const [expCap, setExpCap] = useState<Capability>('doc.write')
  const [expKind, setExpKind] = useState<'global' | 'organization' | 'space' | 'document'>('global')
  const [expTargetId, setExpTargetId] = useState('')
  const [expResult, setExpResult] = useState<ExplainResponse | null>(null)
  const [explaining, setExplaining] = useState(false)

  const canImpersonate = canGlobal('user.impersonate') && !session?.impersonator
  const canWriteUsers = canGlobal('user.write')
  const canWriteRoles = canGlobal('role.write')

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [uRes, rRes, gRes, bRes, oRes] = await Promise.all([
        api<{ users: ManagedUserView[] }>(USERS_PATH).catch(() => ({ users: [] })),
        api<{ roles: RoleView[] }>(ROLES_PATH).catch(() => ({ roles: [] })),
        api<{ groups: GroupView[] }>(GROUPS_PATH).catch(() => ({ groups: [] })),
        api<{ bindings: BindingView[] }>(BINDINGS_PATH).catch(() => ({ bindings: [] })),
        api<OrgTreeView>(ORG_PATH).catch(() => null),
      ])
      setUsers(uRes.users)
      setRoles(rRes.roles)
      setGroups(gRes.groups)
      setBindings(bRes.bindings)
      setOrgTree(oRes)
      if (oRes?.rootId) {
        setNewUserOrg(prev => prev || oRes.rootId)
        setBindOrgId(prev => prev || oRes.rootId)
      }
      if (uRes.users[0]) {
        setSubId(prev => prev || uRes.users[0]!.id)
        setExpUserId(prev => prev || uRes.users[0]!.id)
      }
      if (rRes.roles[0]) {
        setBindRoleId(prev => prev || rRes.roles[0]!.id)
      }
      if (spaces[0]) {
        setBindSpaceId(prev => prev || spaces[0]!.id)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load access control data')
    } finally {
      setLoading(false)
    }
  }, [spaces])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadAll() })
    return () => { active = false }
  }, [loadAll])

  const selectedBindRole = useMemo(() => roles.find(r => r.id === bindRoleId), [roles, bindRoleId])
  const allowedScopeKinds = useMemo<readonly BindingScope['kind'][]>(
    () => (selectedBindRole ? BINDABLE_AT[selectedBindRole.scope] : ['global']),
    [selectedBindRole],
  )
  const effectiveBindScopeKind: BindingScope['kind'] = allowedScopeKinds.includes(bindScopeKind)
    ? bindScopeKind
    : (allowedScopeKinds[0] ?? 'global')

  const handleImpersonate = async (user: ManagedUserView) => {
    try {
      await impersonate(user.id)
      toast.success(`Now acting as ${user.name}`)
      navigate('/')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not impersonate user')
    }
  }

  const handleToggleAdmin = async (user: ManagedUserView) => {
    try {
      await api(`${USERS_PATH}/${user.id}/admin`, { method: 'PUT', body: { admin: !user.isFullAdmin } })
      toast.success(user.isFullAdmin ? `Revoked admin from ${user.name}` : `Promoted ${user.name} to Full Admin`)
      await loadAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update admin status')
    }
  }

  const handleCreateUser = async () => {
    try {
      await api(USERS_PATH, {
        method: 'POST',
        body: {
          name: newUserName.trim(),
          username: newUsername.trim(),
          ...(newUserEmail.trim() && { email: newUserEmail.trim() }),
          ...(newUserPassword && { password: newUserPassword }),
          ...(newUserOrg && { orgNodeId: newUserOrg }),
        },
      })
      setUserModal(false)
      setNewUserName('')
      setNewUsername('')
      setNewUserEmail('')
      setNewUserPassword('')
      toast.success('User account created')
      await loadAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create user')
    }
  }

  const handleCreateRole = async () => {
    const permissions = Object.entries(selectedCaps).map(([capability, conditions]) => ({
      capability,
      conditions: conditions.map(type => ({ type })),
    }))
    if (!roleName.trim() || permissions.length === 0) {
      toast.error('Enter a role name and choose at least one capability')
      return
    }
    try {
      await api(ROLES_PATH, {
        method: 'POST',
        body: { name: roleName.trim(), description: roleDesc.trim(), permissions },
      })
      setRoleModal(false)
      setRoleName('')
      setRoleDesc('')
      setSelectedCaps({})
      toast.success('Custom role created')
      await loadAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create role')
    }
  }

  const handleCreateBinding = async () => {
    let scope: BindingScope
    if (effectiveBindScopeKind === 'global') scope = { kind: 'global' }
    else if (effectiveBindScopeKind === 'organization') scope = { kind: 'organization', nodeId: bindOrgId, reach: bindReach }
    else if (effectiveBindScopeKind === 'space') scope = { kind: 'space', spaceId: bindSpaceId }
    else scope = { kind: 'document', documentId: bindDocId.trim() }

    const subject: NewBinding['subject'] =
      subType === 'anyone' ? { type: 'anyone' } : { type: subType, id: subId }

    try {
      await api(BINDINGS_PATH, { method: 'POST', body: { subject, roleId: bindRoleId, scope } })
      setBindingModal(false)
      toast.success('Role binding created')
      await loadAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create binding')
    }
  }

  const runExplain = async () => {
    setExplaining(true)
    try {
      const params = new URLSearchParams({ capability: expCap, kind: expKind })
      if (expUserId) params.set('userId', expUserId)
      if (expKind !== 'global' && expTargetId.trim()) params.set('targetId', expTargetId.trim())
      const res = await api<ExplainResponse>(`${EXPLAIN_PATH}?${params.toString()}`)
      setExpResult(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Explain failed')
    } finally {
      setExplaining(false)
    }
  }

  return (
    <AppFrame
      topbarLeft={<strong>Access Control &amp; RBAC</strong>}
      topbarRight={
        <div style={{ display: 'flex', gap: 6 }}>
          {tab === 'users' && canWriteUsers && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => setUserModal(true)}>New User</Button>
          )}
          {tab === 'roles' && canWriteRoles && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => setRoleModal(true)}>New Role</Button>
          )}
          {tab === 'bindings' && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => setBindingModal(true)}>Add Binding</Button>
          )}
        </div>
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner">
          <div>
            <h1>Principled 4-Scope RBAC</h1>
            <p className="fl-muted fl-small">
              Manage users, impersonation, system and custom roles, multi-scope bindings (Global, Organization, Space, Document), and inspect effective policy decisions.
            </p>
          </div>

          {error && <Alert tone="danger">{error}</Alert>}

          <div className="fl-tabs" role="tablist">
            {(
              [
                ['users', `Users (${users.length})`],
                ['roles', `Roles (${roles.length})`],
                ['bindings', `Bindings (${bindings.length})`],
                ['explain', 'Policy Explainer'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                className="fl-tabs__btn"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {loading ? (
            <div style={{ padding: 24 }} className="fl-muted">Loading access control state…</div>
          ) : tab === 'users' ? (
            <div className="fl-table-wrap">
              <table className="fl-table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Organization</th>
                    <th>Auth</th>
                    <th>Role</th>
                    <th>Last Active</th>
                    <th style={{ width: 230 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map(user => (
                    <tr key={user.id}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Avatar name={user.name} src={user.avatar} size={28} />
                          <div>
                            <div style={{ fontWeight: 560 }}>{user.name}</div>
                            <div className="fl-faint" style={{ fontSize: '0.76rem' }}>
                              @{user.username}{user.email ? ` · ${user.email}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="fl-small">{user.orgPath.join(' / ')}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {user.hasPassword && <Badge>Password</Badge>}
                          {user.hasOidc && <Badge tone="accent">SSO</Badge>}
                        </div>
                      </td>
                      <td>
                        {user.isFullAdmin ? <Badge tone="warning">Full Admin</Badge> : <Badge>Member</Badge>}
                      </td>
                      <td className="fl-small fl-muted">
                        {user.lastActiveAt ? formatRelativeTime(user.lastActiveAt) : 'Never'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {canImpersonate && user.id !== session?.user?.id && (
                            <Button size="sm" icon="eye" onClick={() => void handleImpersonate(user)}>
                              Impersonate
                            </Button>
                          )}
                          {canWriteUsers && user.id !== session?.user?.id && (
                            <Button size="sm" variant="ghost" onClick={() => void handleToggleAdmin(user)}>
                              {user.isFullAdmin ? 'Demote' : 'Make Admin'}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : tab === 'roles' ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
              {roles.map(role => (
                <div key={role.id} className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <strong>{role.name}</strong>
                        <Badge tone="accent">{SCOPE_LABELS[role.scope]}</Badge>
                        {role.system && <Badge>System</Badge>}
                      </div>
                      <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{role.description}</p>
                    </div>
                    {!role.system && canWriteRoles && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={async () => {
                          try {
                            await api(`${ROLES_PATH}/${role.id}`, { method: 'DELETE' })
                            toast.success(`Deleted role ${role.name}`)
                            await loadAll()
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : 'Cannot delete role')
                          }
                        }}
                      >
                        Delete
                      </Button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {role.permissions.map(p => (
                      <Badge key={p.capability}>
                        {p.capability}
                        {p.conditions.length > 0 ? ` (${p.conditions.map(c => c.type).join(', ')})` : ''}
                      </Badge>
                    ))}
                  </div>
                  <div className="fl-faint" style={{ fontSize: '0.76rem' }}>
                    {role.bindingCount} active binding(s)
                  </div>
                </div>
              ))}
            </div>
          ) : tab === 'bindings' ? (
            bindings.length === 0 ? (
              <EmptyState icon="shield" title="No bindings visible" description="Add role bindings to grant access across global, org, space, or document scopes." />
            ) : (
              <div className="fl-table-wrap">
                <table className="fl-table">
                  <thead>
                    <tr>
                      <th>Subject</th>
                      <th>Role</th>
                      <th>Scope</th>
                      <th style={{ width: 90 }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bindings.map(b => (
                      <tr key={b.id}>
                        <td>
                          {b.subject.type === 'user' ? (
                            <span><strong>{b.subject.name}</strong> <span className="fl-faint">@{b.subject.username}</span></span>
                          ) : b.subject.type === 'group' ? (
                            <span><Badge tone="accent">Group</Badge> <strong>{b.subject.name}</strong></span>
                          ) : (
                            <Badge tone="warning">Anyone (incl. public)</Badge>
                          )}
                        </td>
                        <td>
                          <strong>{b.role.name}</strong>{' '}
                          <Badge>{SCOPE_LABELS[b.role.scope]}</Badge>
                        </td>
                        <td className="fl-small">{b.scopeLabel}</td>
                        <td>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              try {
                                await api(`${BINDINGS_PATH}/${b.id}`, { method: 'DELETE' })
                                toast.success('Binding removed')
                                await loadAll()
                              } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Could not delete binding')
                              }
                            }}
                          >
                            Remove
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 740 }}>
              <div>
                <h2>Access Policy Debugger</h2>
                <p className="fl-muted fl-small">
                  Test whether a principal holds a specific capability on a target and see the exact binding chain that grants it.
                </p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <Field label="Principal">
                  <select className="fl-select" value={expUserId} onChange={e => setExpUserId(e.target.value)}>
                    <option value="">Anonymous (Unauthenticated)</option>
                    {users.map(u => (
                      <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>
                    ))}
                  </select>
                </Field>
                <Field label="Capability">
                  <select className="fl-select" value={expCap} onChange={e => setExpCap(e.target.value as Capability)}>
                    {ALL_CAPABILITIES.map(cap => (
                      <option key={cap} value={cap}>{cap}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Target Kind">
                  <select
                    className="fl-select"
                    value={expKind}
                    onChange={e => {
                      const next = e.target.value as 'global' | 'organization' | 'space' | 'document'
                      setExpKind(next)
                      if (next === 'organization' && orgTree?.rootId) setExpTargetId(orgTree.rootId)
                      else if (next === 'space' && spaces[0]) setExpTargetId(spaces[0].id)
                      else setExpTargetId('')
                    }}
                  >
                    <option value="global">Global</option>
                    <option value="organization">Organization Node</option>
                    <option value="space">Space</option>
                    <option value="document">Document</option>
                  </select>
                </Field>
                {expKind !== 'global' && (
                  <Field label={expKind === 'organization' ? 'Org Node' : expKind === 'space' ? 'Space' : 'Document ID'}>
                    {expKind === 'organization' && orgTree ? (
                      <select className="fl-select" value={expTargetId} onChange={e => setExpTargetId(e.target.value)}>
                        {orgTree.nodes.map(n => (
                          <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>
                        ))}
                      </select>
                    ) : expKind === 'space' ? (
                      <select className="fl-select" value={expTargetId} onChange={e => setExpTargetId(e.target.value)}>
                        {spaces.map(s => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    ) : (
                      <input className="fl-input" placeholder="Document UUID" value={expTargetId} onChange={e => setExpTargetId(e.target.value)} />
                    )}
                  </Field>
                )}
              </div>
              <div>
                <Button variant="primary" icon="shield" busy={explaining} onClick={() => void runExplain()}>
                  Explain Decision
                </Button>
              </div>
              {expResult && (
                <div className="fl-card" style={{ background: 'var(--fl-bg-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Badge tone={expResult.allowed ? 'success' : 'danger'}>
                      {expResult.allowed ? 'ALLOWED' : 'DENIED'}
                    </Badge>
                    <code>{expResult.capability}</code>
                  </div>
                  {expResult.grants.length === 0 ? (
                    <p className="fl-muted fl-small">No matching role bindings grant this capability on the target.</p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {expResult.grants.map(g => (
                        <div key={g.bindingId} className="fl-small">
                          <strong>{g.roleName}</strong> via{' '}
                          <code>{g.via.type === 'group' ? `group:${g.via.name}` : g.via.type}</code>{' '}
                          on <code>{JSON.stringify(g.scope)}</code>
                          {g.conditions.length > 0 && ` [conditions: ${g.conditions.map(c => c.type).join(', ')}]`}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Create User Modal */}
      <Modal
        open={userModal}
        onClose={() => setUserModal(false)}
        title="Create User Account"
        footer={
          <>
            <Button onClick={() => setUserModal(false)}>Cancel</Button>
            <Button variant="primary" disabled={!newUserName.trim() || !newUsername.trim()} onClick={() => void handleCreateUser()}>
              Create User
            </Button>
          </>
        }
      >
        <Field label="Full Name">
          <input className="fl-input" value={newUserName} onChange={e => setNewUserName(e.target.value)} placeholder="Lin Mei" />
        </Field>
        <Field label="Username">
          <input className="fl-input" value={newUsername} onChange={e => setNewUsername(e.target.value)} placeholder="linmei" />
        </Field>
        <Field label="Email (optional)">
          <input className="fl-input" type="email" value={newUserEmail} onChange={e => setNewUserEmail(e.target.value)} placeholder="linmei@company.local" />
        </Field>
        <Field label="Initial Password (min 8 chars, optional for SSO-only)">
          <input className="fl-input" type="password" value={newUserPassword} onChange={e => setNewUserPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        {orgTree && (
          <Field label="Department / Org Node">
            <select className="fl-select" value={newUserOrg} onChange={e => setNewUserOrg(e.target.value)}>
              {orgTree.nodes.map(n => (
                <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>
              ))}
            </select>
          </Field>
        )}
      </Modal>

      {/* Create Custom Role Modal */}
      <Modal
        open={roleModal}
        onClose={() => setRoleModal(false)}
        title="Create Custom Role"
        wide
        footer={
          <>
            <Button onClick={() => setRoleModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreateRole()}>Create Role</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Role Name">
            <input className="fl-input" value={roleName} onChange={e => setRoleName(e.target.value)} placeholder="DocReviewer" />
          </Field>
          <Field label="Capability Scope">
            <select
              className="fl-select"
              value={roleScopeChoice}
              onChange={e => {
                setRoleScopeChoice(e.target.value as CapabilityScope)
                setSelectedCaps({})
              }}
            >
              {(['global', 'organization', 'space', 'document'] as const).map(s => (
                <option key={s} value={s}>{SCOPE_LABELS[s]}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Description">
          <input className="fl-input" value={roleDesc} onChange={e => setRoleDesc(e.target.value)} placeholder="What this role grants" />
        </Field>
        <div>
          <div className="fl-field__label" style={{ marginBottom: 8 }}>Capabilities ({SCOPE_LABELS[roleScopeChoice]} scope)</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {ofScope(roleScopeChoice).map(cap => {
              const checked = Object.hasOwn(selectedCaps, cap)
              const conds = conditionsForCapability(cap)
              return (
                <div key={cap} className="fl-card" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.84rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => {
                        setSelectedCaps(prev => {
                          const next = { ...prev }
                          if (e.target.checked) next[cap] = []
                          else delete next[cap]
                          return next
                        })
                      }}
                    />
                    <code>{cap}</code>
                  </label>
                  {checked && conds.length > 0 && (
                    <div style={{ paddingLeft: 20, display: 'flex', gap: 8 }}>
                      {conds.map(cond => (
                        <label key={cond} style={{ fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--fl-text-muted)' }}>
                          <input
                            type="checkbox"
                            checked={(selectedCaps[cap] ?? []).includes(cond)}
                            onChange={e => {
                              setSelectedCaps(prev => {
                                const current = prev[cap] ?? []
                                return {
                                  ...prev,
                                  [cap]: e.target.checked ? [...current, cond] : current.filter(c => c !== cond),
                                }
                              })
                            }}
                          />
                          {cond}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </Modal>

      {/* Add Binding Modal */}
      <Modal
        open={bindingModal}
        onClose={() => setBindingModal(false)}
        title="Add Role Binding"
        footer={
          <>
            <Button onClick={() => setBindingModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreateBinding()}>Create Binding</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Subject Kind">
            <select
              className="fl-select"
              value={subType}
              onChange={e => {
                const next = e.target.value as 'user' | 'group' | 'anyone'
                setSubType(next)
                if (next === 'user' && users[0]) setSubId(users[0].id)
                if (next === 'group' && groups[0]) setSubId(groups[0].id)
              }}
            >
              <option value="user">User</option>
              <option value="group">Group</option>
              <option value="anyone">Anyone</option>
            </select>
          </Field>
          {subType !== 'anyone' && (
            <Field label={subType === 'user' ? 'User' : 'Group'}>
              <select className="fl-select" value={subId} onChange={e => setSubId(e.target.value)}>
                {subType === 'user'
                  ? users.map(u => <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>)
                  : groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        <Field label="Role">
          <select className="fl-select" value={bindRoleId} onChange={e => setBindRoleId(e.target.value)}>
            {roles.map(r => (
              <option key={r.id} value={r.id}>{r.name} ({SCOPE_LABELS[r.scope]})</option>
            ))}
          </select>
        </Field>
        <Field label="Bind At Scope">
          <select className="fl-select" value={effectiveBindScopeKind} onChange={e => setBindScopeKind(e.target.value as BindingScope['kind'])}>
            {allowedScopeKinds.map(kind => (
              <option key={kind} value={kind}>{kind}</option>
            ))}
          </select>
        </Field>
        {effectiveBindScopeKind === 'organization' && orgTree && (
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
            <Field label="Organization Node">
              <select className="fl-select" value={bindOrgId} onChange={e => setBindOrgId(e.target.value)}>
                {orgTree.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
              </select>
            </Field>
            <Field label="Reach">
              <select className="fl-select" value={bindReach} onChange={e => setBindReach(e.target.value as OrgReach)}>
                {ORG_REACHES.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </Field>
          </div>
        )}
        {effectiveBindScopeKind === 'space' && (
          <Field label="Space">
            <select className="fl-select" value={bindSpaceId} onChange={e => setBindSpaceId(e.target.value)}>
              {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        )}
        {effectiveBindScopeKind === 'document' && (
          <Field label="Document UUID">
            <input className="fl-input" value={bindDocId} onChange={e => setBindDocId(e.target.value)} placeholder="Document UUID" />
          </Field>
        )}
      </Modal>
    </AppFrame>
  )
}
