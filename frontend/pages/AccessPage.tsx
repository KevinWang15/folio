import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { notify } from '../lib/notify.ts'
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
  DOCUMENT_REACHES,
  type DocumentReach,
  ORG_REACHES,
  conditionsForCapability,
  ofScope,
  type BindingScope,
  type Capability,
  type CapabilityScope,
  type ConditionType,
  type OrgReach,
} from '#shared/capabilities.ts'
import { SEARCH_PATH, searchPath, type SearchHit, type SearchResults } from '#shared/search.ts'
import { api, ApiError } from '../api.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, confirm, EmptyState, Field, Modal, Tabs } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

type TabKey = 'users' | 'roles' | 'bindings' | 'explain'
const VALID_TABS = new Set<TabKey>(['users', 'roles', 'bindings', 'explain'])

const SCOPE_LABELS: Record<CapabilityScope, string> = {
  global: 'Global',
  organization: 'Organization',
  space: 'Space',
  document: 'Document',
}

function DocumentPicker({
  value,
  onChange,
  label = 'Document',
}: {
  value: string
  onChange: (docId: string) => void
  label?: string
}) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [selectedTitle, setSelectedTitle] = useState<string | null>(null)

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api<SearchResults>(searchPath({ q: trimmed, type: 'document', limit: 8 }), { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setHits(res.hits) })
        .catch(() => { if (!abort.signal.aborted) setHits([]) })
    }, 180)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [query])

  const visibleHits = query.trim() ? hits : []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Field label={label} hint="Search by title or paste a document UUID.">
        <input
          className="fl-input"
          placeholder="Search document title or paste UUID…"
          value={selectedTitle ?? (query || value)}
          onChange={e => {
            const next = e.target.value
            setSelectedTitle(null)
            setQuery(next)
            if (/^[0-9a-f-]{36}$/i.test(next.trim())) onChange(next.trim())
            else if (!next.trim()) onChange('')
          }}
        />
      </Field>
      {visibleHits.length > 0 && !selectedTitle && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 150, overflowY: 'auto', border: '1px solid var(--fl-border)', borderRadius: 'var(--fl-radius-sm)', padding: 4 }}>
          {visibleHits.map(hit => (
            <button
              key={hit.id}
              type="button"
              className="fl-menu__item"
              onClick={() => {
                onChange(hit.id)
                setSelectedTitle(`${hit.title}${hit.spaceName ? ` (${hit.spaceName})` : ''}`)
                setHits([])
              }}
            >
              <strong style={{ flex: 1 }}>{hit.title}</strong>
              {hit.spaceName && <Badge>{hit.spaceName}</Badge>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function AccessPage() {
  const { session, impersonate, canGlobal } = useSession()
  const { spaces } = useWorkspace()
  const [searchParams, setSearchParams] = useSearchParams()

  const rawTab = searchParams.get('tab') as TabKey | null
  const tab: TabKey = rawTab && VALID_TABS.has(rawTab) ? rawTab : 'users'
  const setTab = (next: TabKey) => setSearchParams(next === 'users' ? {} : { tab: next }, { replace: true })

  const [users, setUsers] = useState<ManagedUserView[]>([])
  const [roles, setRoles] = useState<RoleView[]>([])
  const [groups, setGroups] = useState<GroupView[]>([])
  const [bindings, setBindings] = useState<BindingView[]>([])
  const [orgTree, setOrgTree] = useState<OrgTreeView | null>(null)
  const [searchStatus, setSearchStatus] = useState<{ configured: boolean; semanticEnabled: boolean } | null>(null)
  const [reindexing, setReindexing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Create User modal state
  const [userModal, setUserModal] = useState(false)
  const [userModalError, setUserModalError] = useState<string | null>(null)
  const [newUserName, setNewUserName] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserPassword, setNewUserPassword] = useState('')
  const [newUserOrg, setNewUserOrg] = useState('')

  // Edit User modal state
  const [editingUser, setEditingUser] = useState<ManagedUserView | null>(null)
  const [editUserName, setEditUserName] = useState('')
  const [editUserEmail, setEditUserEmail] = useState('')
  const [editUserOrg, setEditUserOrg] = useState('')
  const [editUserPassword, setEditUserPassword] = useState('')
  const [editUserError, setEditUserError] = useState<string | null>(null)

  // Create / Edit Role modal state
  const [roleModal, setRoleModal] = useState(false)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [roleModalError, setRoleModalError] = useState<string | null>(null)
  const [roleName, setRoleName] = useState('')
  const [roleDesc, setRoleDesc] = useState('')
  const [roleScopeChoice, setRoleScopeChoice] = useState<CapabilityScope>('document')
  const [selectedCaps, setSelectedCaps] = useState<Record<string, ConditionType[]>>({})

  // Create Binding modal state
  const [bindingModal, setBindingModal] = useState(false)
  const [bindingModalError, setBindingModalError] = useState<string | null>(null)
  const [subType, setSubType] = useState<'user' | 'group' | 'anyone'>('user')
  const [subId, setSubId] = useState('')
  const [bindRoleId, setBindRoleId] = useState('')
  const [bindScopeKind, setBindScopeKind] = useState<BindingScope['kind']>('global')
  const [bindOrgId, setBindOrgId] = useState('')
  const [bindReach, setBindReach] = useState<OrgReach>('descendants')
  const [bindSpaceId, setBindSpaceId] = useState('')
  const [bindDocReach, setBindDocReach] = useState<DocumentReach>('self')
  const [bindDocId, setBindDocId] = useState('')

  // Explain Access state
  const [expUserId, setExpUserId] = useState('')
  const [expCap, setExpCap] = useState<Capability>('doc.write')
  const [expKind, setExpKind] = useState<'global' | 'organization' | 'space' | 'document'>('global')
  const [expTargetId, setExpTargetId] = useState('')
  const [expResult, setExpResult] = useState<ExplainResponse | null>(null)
  const [expError, setExpError] = useState<string | null>(null)
  const [explaining, setExplaining] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const [bindingSearch, setBindingSearch] = useState('')
  const [transferTargetId, setTransferTargetId] = useState('')

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase()
    if (!q) return users
    return users.filter(u =>
      u.name.toLowerCase().includes(q)
      || u.username.toLowerCase().includes(q)
      || (u.email?.toLowerCase().includes(q) ?? false)
      || u.orgPath.join(' / ').toLowerCase().includes(q),
    )
  }, [users, userSearch])

  const filteredBindings = useMemo(() => {
    const q = bindingSearch.trim().toLowerCase()
    if (!q) return bindings
    return bindings.filter(b => {
      const sub = b.subject.type === 'user'
        ? `${b.subject.name} ${b.subject.username}`
        : b.subject.type === 'group'
          ? b.subject.name
          : 'anyone public'
      return `${sub} ${b.role.name} ${b.scopeLabel}`.toLowerCase().includes(q)
    })
  }, [bindings, bindingSearch])

  const describeScope = useCallback((scope: BindingScope): string => {
    if (scope.kind === 'global') return 'Global'
    if (scope.kind === 'organization') {
      const node = orgTree?.nodes.find(n => n.id === scope.nodeId)
      return `Org: ${node ? node.path.join(' / ') : scope.nodeId} (${scope.reach})`
    }
    if (scope.kind === 'space') {
      const sp = spaces.find(s => s.id === scope.spaceId)
      return `Space: ${sp ? sp.name : scope.spaceId}`
    }
    return `Document: ${scope.documentId.slice(0, 8)}… (${scope.reach ?? 'self'})`
  }, [orgTree, spaces])

  const canImpersonate = canGlobal('user.impersonate') && !session?.impersonator
  const canWriteUsers = canGlobal('user.write')
  const canWriteRoles = canGlobal('role.write')
  const canReindex = canGlobal('search.reindex')

  useEffect(() => {
    document.title = 'Access & RBAC — Folio'
  }, [])

  const loadAbortRef = useRef<AbortController | null>(null)

  const loadAll = useCallback(async () => {
    loadAbortRef.current?.abort()
    const abort = new AbortController()
    loadAbortRef.current = abort
    setLoading(true)
    setError(null)
    const allowForbidden = <T,>(fallback: T) => (err: unknown): T => {
      if (err instanceof ApiError && err.status === 403) return fallback
      throw err
    }
    try {
      const [uRes, rRes, gRes, bRes, oRes, sRes] = await Promise.all([
        api<{ users: ManagedUserView[] }>(USERS_PATH, { signal: abort.signal }).catch(allowForbidden({ users: [] as ManagedUserView[] })),
        api<{ roles: RoleView[] }>(ROLES_PATH, { signal: abort.signal }).catch(allowForbidden({ roles: [] as RoleView[] })),
        api<{ groups: GroupView[] }>(GROUPS_PATH, { signal: abort.signal }).catch(allowForbidden({ groups: [] as GroupView[] })),
        api<{ bindings: BindingView[] }>(BINDINGS_PATH, { signal: abort.signal }).catch(allowForbidden({ bindings: [] as BindingView[] })),
        api<OrgTreeView>(ORG_PATH, { signal: abort.signal }).catch(allowForbidden<OrgTreeView | null>(null)),
        canReindex
          ? api<{ configured: boolean; semanticEnabled: boolean }>(`${SEARCH_PATH}/status`, { signal: abort.signal }).catch(() => null)
          : Promise.resolve(null),
      ])
      if (abort.signal.aborted) return
      setUsers(uRes.users)
      setRoles(rRes.roles)
      setGroups(gRes.groups)
      setBindings(bRes.bindings)
      setOrgTree(oRes)
      setSearchStatus(sRes)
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
      if (!abort.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Failed to load access control data')
      }
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }, [spaces, canReindex])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadAll() })
    return () => {
      active = false
      loadAbortRef.current?.abort()
    }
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
    const ok = await confirm({
      title: `Impersonate ${user.name}?`,
      message: `Your session will reload acting as @${user.username}. All actions are audited under your real identity.`,
      confirmLabel: 'Impersonate',
    })
    if (!ok) return
    try {
      await impersonate(user.id)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Could not impersonate user')
    }
  }

  const handleToggleAdmin = async (user: ManagedUserView) => {
    const ok = await confirm({
      title: user.isFullAdmin ? `Demote ${user.name}?` : `Promote ${user.name} to Full Admin?`,
      message: user.isFullAdmin
        ? `Revoke Full Admin privileges from @${user.username}? Their Personal Space ownership will be preserved.`
        : `Grant Full Admin capabilities across global and root organization scopes to @${user.username}?`,
      confirmLabel: user.isFullAdmin ? 'Demote' : 'Make Admin',
      tone: user.isFullAdmin ? 'danger' : 'default',
    })
    if (!ok) return
    try {
      await api(`${USERS_PATH}/${user.id}/admin`, { method: 'PUT', body: { admin: !user.isFullAdmin } })
      notify.success(user.isFullAdmin ? `Revoked admin from ${user.name}` : `Promoted ${user.name} to Full Admin`)
      await loadAll()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Failed to update admin status')
    }
  }

  const handleCreateUser = async () => {
    setUserModalError(null)
    if (newUserPassword && newUserPassword.length < 8) {
      setUserModalError('Initial password must be at least 8 characters.')
      return
    }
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
      notify.success('User account created')
      await loadAll()
    } catch (err) {
      setUserModalError(err instanceof ApiError ? err.message : 'Could not create user.')
    }
  }

  const openEditUser = (user: ManagedUserView) => {
    setEditingUser(user)
    setEditUserName(user.name)
    setEditUserEmail(user.email ?? '')
    setEditUserOrg(user.orgNodeId)
    setEditUserPassword('')
    setEditUserError(null)
  }

  const handleSaveUserEdit = async () => {
    if (!editingUser || !editUserName.trim()) return
    setEditUserError(null)
    if (editUserPassword && editUserPassword.length < 8) {
      setEditUserError('Replacement password must be at least 8 characters.')
      return
    }
    try {
      await api(`${USERS_PATH}/${editingUser.id}`, {
        method: 'PATCH',
        body: {
          name: editUserName.trim(),
          email: editUserEmail.trim() || null,
          ...(editUserOrg && { orgNodeId: editUserOrg }),
          ...(editUserPassword && { password: editUserPassword }),
        },
      })
      setEditingUser(null)
      notify.success('User account updated')
      await loadAll()
    } catch (err) {
      setEditUserError(err instanceof ApiError ? err.message : 'Could not update user.')
    }
  }

  const openNewRole = () => {
    setEditingRoleId(null)
    setRoleName('')
    setRoleDesc('')
    setRoleScopeChoice('document')
    setSelectedCaps({})
    setRoleModalError(null)
    setRoleModal(true)
  }

  const openEditRole = (role: RoleView) => {
    setEditingRoleId(role.id)
    setRoleName(role.name)
    setRoleDesc(role.description)
    setRoleScopeChoice(role.scope)
    const caps: Record<string, ConditionType[]> = {}
    for (const p of role.permissions) {
      caps[p.capability] = p.conditions.map(c => c.type)
    }
    setSelectedCaps(caps)
    setRoleModalError(null)
    setRoleModal(true)
  }

  const handleSaveRole = async () => {
    setRoleModalError(null)
    const permissions = Object.entries(selectedCaps).map(([capability, conditions]) => ({
      capability,
      conditions: conditions.map(type => ({ type })),
    }))
    if (!roleName.trim() || permissions.length === 0) {
      setRoleModalError('Enter a role name and select at least one capability.')
      return
    }
    try {
      if (editingRoleId) {
        await api(`${ROLES_PATH}/${editingRoleId}`, {
          method: 'PATCH',
          body: { name: roleName.trim(), description: roleDesc.trim(), permissions },
        })
        notify.success('Custom role updated')
      } else {
        await api(ROLES_PATH, {
          method: 'POST',
          body: { name: roleName.trim(), description: roleDesc.trim(), permissions },
        })
        notify.success('Custom role created')
      }
      setRoleModal(false)
      await loadAll()
    } catch (err) {
      setRoleModalError(err instanceof ApiError ? err.message : 'Could not save role.')
    }
  }

  const handleCreateBinding = async () => {
    setBindingModalError(null)
    let scope: BindingScope
    if (effectiveBindScopeKind === 'global') scope = { kind: 'global' }
    else if (effectiveBindScopeKind === 'organization') scope = { kind: 'organization', nodeId: bindOrgId, reach: bindReach }
    else if (effectiveBindScopeKind === 'space') scope = { kind: 'space', spaceId: bindSpaceId }
    else {
      if (!bindDocId.trim()) {
        setBindingModalError('Select a target document.')
        return
      }
      scope = { kind: 'document', documentId: bindDocId.trim(), reach: bindDocReach }
    }

    const subject: NewBinding['subject'] =
      subType === 'anyone' ? { type: 'anyone' } : { type: subType, id: subId }

    try {
      await api(BINDINGS_PATH, { method: 'POST', body: { subject, roleId: bindRoleId, scope } })
      setBindingModal(false)
      notify.success('Role binding created')
      await loadAll()
    } catch (err) {
      setBindingModalError(err instanceof ApiError ? err.message : 'Could not create binding.')
    }
  }

  const runExplain = async () => {
    setExplaining(true)
    setExpError(null)
    try {
      const params = new URLSearchParams({ capability: expCap, kind: expKind })
      if (expUserId) params.set('userId', expUserId)
      if (expKind !== 'global' && expTargetId.trim()) params.set('targetId', expTargetId.trim())
      const res = await api<ExplainResponse>(`${EXPLAIN_PATH}?${params.toString()}`)
      setExpResult(res)
    } catch (err) {
      setExpResult(null)
      setExpError(err instanceof ApiError ? err.message : 'Explain failed.')
    } finally {
      setExplaining(false)
    }
  }

  const handleReindex = async () => {
    setReindexing(true)
    try {
      const res = await api<{ ok: boolean; semanticEnabled: boolean }>(`${SEARCH_PATH}/reindex`, { method: 'POST' })
      setSearchStatus(prev => ({ configured: prev?.configured ?? true, semanticEnabled: res.semanticEnabled }))
      notify.success('Search index rebuilt')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Reindex failed')
    } finally {
      setReindexing(false)
    }
  }

  return (
    <AppFrame
      topbarLeft={<strong>Access Control &amp; RBAC</strong>}
      topbarRight={
        <div style={{ display: 'flex', gap: 6 }}>
          {tab === 'users' && canWriteUsers && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => { setUserModalError(null); setUserModal(true) }}>New User</Button>
          )}
          {tab === 'roles' && canWriteRoles && (
            <Button size="sm" variant="primary" icon="plus" onClick={openNewRole}>New Role</Button>
          )}
          {tab === 'bindings' && (
            <Button size="sm" variant="primary" icon="plus" onClick={() => { setBindingModalError(null); setBindingModal(true) }}>Add Binding</Button>
          )}
        </div>
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <h1>Principled 4-Scope RBAC</h1>
              <p className="fl-muted fl-small">
                Manage users, sessions, impersonation, system and custom roles, multi-scope bindings, and inspect effective policy decisions.
              </p>
            </div>
            {canReindex && searchStatus && (
              <div className="fl-card" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="fl-small">
                  <strong>Search:</strong>{' '}
                  <Badge tone={searchStatus.configured ? 'success' : 'warning'}>
                    {searchStatus.configured ? 'Meilisearch' : 'PostgreSQL Fallback'}
                  </Badge>{' '}
                  {searchStatus.semanticEnabled && <Badge tone="accent">Semantic</Badge>}
                </div>
                <Button size="sm" icon="refresh" busy={reindexing} onClick={() => handleReindex()}>
                  Reindex
                </Button>
              </div>
            )}
          </div>

          {error && <Alert tone="danger">{error}</Alert>}

          <Tabs<TabKey>
            value={tab}
            onChange={setTab}
            ariaLabel="Access control sections"
            items={[
              { value: 'users', label: 'Users', count: users.length },
              { value: 'roles', label: 'Roles', count: roles.length },
              { value: 'bindings', label: 'Bindings', count: bindings.length },
              { value: 'explain', label: 'Policy Explainer' },
            ]}
          />

          {loading ? (
            <div style={{ padding: 24 }} className="fl-muted">Loading access control state…</div>
          ) : tab === 'users' ? (
            <div className="fl-stack">
              <div className="fl-between">
                <input
                  className="fl-input"
                  style={{ maxWidth: 320 }}
                  aria-label="Filter users"
                  placeholder="Filter users by name, @username, email, or org…"
                  value={userSearch}
                  onChange={e => setUserSearch(e.target.value)}
                />
                <span className="fl-faint fl-small">{filteredUsers.length} of {users.length} users</span>
              </div>
              <div className="fl-table-wrap">
                <table className="fl-table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Organization</th>
                      <th>Auth &amp; Sessions</th>
                      <th>Status &amp; Role</th>
                      <th>Last Active</th>
                      <th className="fl-table__actions" style={{ width: 280 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map(user => (
                      <tr key={user.id} style={user.disabledAt ? { opacity: 0.65 } : undefined}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Avatar name={user.name} src={user.avatar} size={28} />
                            <div>
                              <div style={{ fontWeight: 560 }}>{user.name}</div>
                              <div className="fl-faint" style={{ fontSize: '0.76rem' }}>
                                @{user.username}{user.email ? ` · ${user.email}` : ''}
                                {typeof user.ownedDocCount === 'number' && user.ownedDocCount > 0 ? ` · ${user.ownedDocCount} docs` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="fl-small">{user.orgPath.join(' / ')}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {user.hasPassword && <Badge>Password</Badge>}
                            {user.hasOidc && <Badge tone="accent">SSO</Badge>}
                            {typeof user.activeSessions === 'number' && user.activeSessions > 0 && (
                              <Badge tone="success">{user.activeSessions} active</Badge>
                            )}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {user.disabledAt && <Badge tone="danger">Disabled</Badge>}
                            {user.isFullAdmin ? <Badge tone="warning">Full Admin</Badge> : <Badge>Member</Badge>}
                          </div>
                        </td>
                        <td className="fl-small fl-muted">
                          {user.lastActiveAt ? formatRelativeTime(user.lastActiveAt) : 'Never'}
                        </td>
                        <td className="fl-table__actions">
                          <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {canWriteUsers && (
                              <Button size="sm" variant="ghost" onClick={() => { setTransferTargetId(''); openEditUser(user) }}>
                                Edit
                              </Button>
                            )}
                            {canImpersonate && !user.disabledAt && user.id !== session?.user?.id && (
                              <Button size="sm" icon="eye" actionKey="impersonate" onClick={() => handleImpersonate(user)}>
                                Impersonate
                              </Button>
                            )}
                            {canWriteUsers && user.id !== session?.user?.id && (
                              <Button size="sm" variant="ghost" actionKey={`user:${user.id}`} onClick={() => handleToggleAdmin(user)}>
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
                      <div style={{ display: 'flex', gap: 4 }}>
                        <Button size="sm" variant="ghost" onClick={() => openEditRole(role)}>Edit</Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            const ok = await confirm({
                              title: 'Delete custom role',
                              message: `Delete role "${role.name}"? Roles with active bindings cannot be deleted.`,
                              confirmLabel: 'Delete',
                              tone: 'danger',
                            })
                            if (!ok) return
                            try {
                              await api(`${ROLES_PATH}/${role.id}`, { method: 'DELETE' })
                              notify.success(`Deleted role ${role.name}`)
                              await loadAll()
                            } catch (err) {
                              notify.error(err instanceof Error ? err.message : 'Cannot delete role')
                            }
                          }}
                        >
                          Delete
                        </Button>
                      </div>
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
                  <div className="fl-faint" style={{ fontSize: '0.76rem', marginTop: 'auto', paddingTop: 8, borderTop: '1px solid var(--fl-border)' }}>
                    {role.bindingCount} active binding(s)
                  </div>
                </div>
              ))}
            </div>
          ) : tab === 'bindings' ? (
            bindings.length === 0 ? (
              <EmptyState icon="shield" title="No bindings visible" description="Add role bindings to grant access across global, org, space, or document scopes." />
            ) : (
              <div className="fl-stack">
                <div className="fl-between">
                  <input
                    className="fl-input"
                    style={{ maxWidth: 320 }}
                    aria-label="Filter bindings"
                    placeholder="Filter bindings by user, group, role, or scope…"
                    value={bindingSearch}
                    onChange={e => setBindingSearch(e.target.value)}
                  />
                  <span className="fl-faint fl-small">{filteredBindings.length} of {bindings.length} bindings</span>
                </div>
                <div className="fl-table-wrap">
                  <table className="fl-table">
                    <thead>
                      <tr>
                        <th>Subject</th>
                        <th>Role</th>
                        <th>Scope</th>
                        <th className="fl-table__actions" style={{ width: 90 }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBindings.map(b => (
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
                          <td className="fl-small">
                            {b.scopeLabel}{b.scope.kind === 'document' && ' · ' + (b.scope.reach ?? 'self')}
                            {b.inherited && <> <Badge>Inherited</Badge></>}
                          </td>
                          <td className="fl-table__actions">
                            {b.removable !== false && (
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={async () => {
                                  const ok = await confirm({
                                    title: 'Remove role binding',
                                    message: `Remove ${b.role.name} binding on ${b.scopeLabel}?`,
                                    confirmLabel: 'Remove',
                                    tone: 'danger',
                                  })
                                  if (!ok) return
                                  try {
                                    await api(`${BINDINGS_PATH}/${b.id}`, { method: 'DELETE' })
                                    notify.success('Binding removed')
                                    await loadAll()
                                  } catch (err) {
                                    notify.error(err instanceof Error ? err.message : 'Could not delete binding')
                                  }
                                }}
                              >
                                Remove
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          ) : (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 740 }}>
              <div>
                <h2>Access Policy Debugger</h2>
                <p className="fl-muted fl-small">
                  Test whether a principal holds a specific capability on a target and inspect the exact binding chain.
                </p>
              </div>
              {expError && <Alert tone="danger">{expError}</Alert>}
              <div className="fl-grid-2">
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
                {expKind === 'organization' && orgTree && (
                  <Field label="Org Node">
                    <select className="fl-select" value={expTargetId} onChange={e => setExpTargetId(e.target.value)}>
                      {orgTree.nodes.map(n => (
                        <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>
                      ))}
                    </select>
                  </Field>
                )}
                {expKind === 'space' && (
                  <Field label="Space">
                    <select className="fl-select" value={expTargetId} onChange={e => setExpTargetId(e.target.value)}>
                      {spaces.map(s => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
              {expKind === 'document' && (
                <DocumentPicker value={expTargetId} onChange={setExpTargetId} label="Target Document" />
              )}
              <div>
                <Button variant="primary" icon="shield" busy={explaining} onClick={() => runExplain()}>
                  Explain Decision
                </Button>
              </div>
              {expResult && (
                <div className="fl-card" style={{ background: 'var(--fl-bg-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Badge tone={expResult.allowed ? 'success' : 'danger'}>
                      {expResult.allowed ? 'ALLOWED' : 'DENIED'}
                    </Badge>
                    {expResult.conditional && <Badge tone="warning">Conditional (depends on resource owner/manager)</Badge>}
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
                          on <Badge>{describeScope(g.scope)}</Badge>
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
            <Button variant="primary" disabled={!newUserName.trim() || !newUsername.trim()} actionKey="new-user" onClick={handleCreateUser}>
              Create User
            </Button>
          </>
        }
      >
        {userModalError && <Alert tone="danger">{userModalError}</Alert>}
        <Field label="Full Name">
          <input className="fl-input" value={newUserName} onChange={e => setNewUserName(e.target.value)} placeholder="Lin Mei" />
        </Field>
        <Field label="Username">
          <input className="fl-input" value={newUsername} onChange={e => setNewUsername(e.target.value)} placeholder="linmei" />
        </Field>
        <Field label="Email (optional)">
          <input className="fl-input" type="email" value={newUserEmail} onChange={e => setNewUserEmail(e.target.value)} placeholder="linmei@company.local" />
        </Field>
        <Field label="Initial Password (min 8 chars, leave empty for SSO-only)">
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

      {/* Edit User Modal */}
      <Modal
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title={editingUser ? `Edit User: @${editingUser.username}` : 'Edit User'}
        footer={
          <>
            <Button onClick={() => setEditingUser(null)}>Cancel</Button>
            <Button variant="primary" disabled={!editUserName.trim()} actionKey={`user:${editingUser?.id}`} onClick={handleSaveUserEdit}>
              Save Changes
            </Button>
          </>
        }
      >
        {editUserError && <Alert tone="danger">{editUserError}</Alert>}
        <Field label="Full Name">
          <input className="fl-input" value={editUserName} onChange={e => setEditUserName(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="fl-input" type="email" value={editUserEmail} onChange={e => setEditUserEmail(e.target.value)} placeholder="user@company.local" />
        </Field>
        {orgTree && (
          <Field label="Department / Org Node">
            <select className="fl-select" value={editUserOrg} onChange={e => setEditUserOrg(e.target.value)}>
              {orgTree.nodes.map(n => (
                <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Set / Reset Password (optional)" hint="Leave empty to keep current password. Minimum 8 characters.">
          <input className="fl-input" type="password" value={editUserPassword} onChange={e => setEditUserPassword(e.target.value)} placeholder="New password…" />
        </Field>

        {editingUser && (
          <div className="fl-stack" style={{ paddingTop: 10, borderTop: '1px solid var(--fl-border)' }}>
            {editingUser.id !== session?.user?.id && (editingUser.ownedDocCount ?? 0) > 0 && (
              <div className="fl-card" style={{ padding: 10, background: 'var(--fl-bg-subtle)' }}>
                <div className="fl-field__label" style={{ marginBottom: 6 }}>
                  Transfer Owned Documents ({editingUser.ownedDocCount})
                </div>
                <div className="fl-row">
                  <select
                    aria-label="New document owner"
                    className="fl-select fl-select--sm"
                    value={transferTargetId}
                    onChange={e => setTransferTargetId(e.target.value)}
                  >
                    <option value="">Select new owner…</option>
                    {users
                      .filter(u => u.id !== editingUser.id && !u.disabledAt)
                      .map(u => (
                        <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>
                      ))}
                  </select>
                  <Button
                    size="sm"
                    disabled={!transferTargetId}
                    actionKey={`user:${editingUser?.id}`}
                    onClick={async () => {
                      const target = users.find(u => u.id === transferTargetId)
                      const ok = await confirm({
                        title: 'Transfer document ownership',
                        message: `Transfer all ${editingUser.ownedDocCount} document(s) owned by @${editingUser.username} to @${target?.username ?? 'selected user'}?`,
                        confirmLabel: 'Transfer Ownership',
                      })
                      if (!ok) return
                      try {
                        const res = await api<{ transferredDocuments: number }>(
                          `${USERS_PATH}/${editingUser.id}/transfer-ownership`,
                          { method: 'POST', body: { toUserId: transferTargetId } },
                        )
                        notify.success(`Transferred ${res.transferredDocuments} document(s)`)
                        setTransferTargetId('')
                        setEditingUser(null)
                        await loadAll()
                      } catch (err) {
                        setEditUserError(err instanceof ApiError ? err.message : 'Ownership transfer failed.')
                      }
                    }}
                  >
                    Transfer
                  </Button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {editingUser.hasPassword && editingUser.hasOidc && (
                <Button
                  size="sm"
                  variant="danger"
                  actionKey={`user:${editingUser?.id}`}
                  onClick={async () => {
                    const ok = await confirm({
                      title: 'Remove local password',
                      message: `Disable password login for @${editingUser.username}? They will still be able to sign in via SSO.`,
                      confirmLabel: 'Remove Password',
                      tone: 'danger',
                    })
                    if (!ok) return
                    try {
                      await api(`${USERS_PATH}/${editingUser.id}/password`, { method: 'DELETE' })
                      notify.success('Local password removed')
                      setEditingUser(null)
                      await loadAll()
                    } catch (err) {
                      setEditUserError(err instanceof ApiError ? err.message : 'Failed to remove password.')
                    }
                  }}
                >
                  Remove Password
                </Button>
              )}
              <Button
                size="sm"
                actionKey={`user:${editingUser?.id}`}
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Revoke all sessions',
                    message: `Sign out all active browser sessions and WebSockets for @${editingUser.username}?`,
                    confirmLabel: 'Revoke Sessions',
                    tone: 'danger',
                  })
                  if (!ok) return
                  try {
                    await api(`${USERS_PATH}/${editingUser.id}/revoke-sessions`, { method: 'POST' })
                    notify.success('Active sessions revoked')
                    await loadAll()
                  } catch (err) {
                    setEditUserError(err instanceof ApiError ? err.message : 'Failed to revoke sessions.')
                  }
                }}
              >
                Revoke Sessions ({editingUser.activeSessions ?? 0})
              </Button>
              {editingUser.id !== session?.user?.id && (
                <Button
                  size="sm"
                  variant={editingUser.disabledAt ? 'primary' : 'danger'}
                  actionKey={`user:${editingUser?.id}`}
                  onClick={async () => {
                    const nextDisabled = !editingUser.disabledAt
                    const ok = await confirm({
                      title: nextDisabled ? 'Disable user account' : 'Re-enable user account',
                      message: nextDisabled
                        ? `Disable @${editingUser.username}? This immediately revokes all sessions, PATs, and sign-in access while preserving authored documents.`
                        : `Re-enable @${editingUser.username} so they can sign in again?`,
                      confirmLabel: nextDisabled ? 'Disable Account' : 'Re-enable Account',
                      tone: nextDisabled ? 'danger' : undefined,
                    })
                    if (!ok) return
                    try {
                      await api(`${USERS_PATH}/${editingUser.id}/status`, {
                        method: 'PATCH',
                        body: { disabled: nextDisabled },
                      })
                      notify.success(nextDisabled ? `Disabled @${editingUser.username}` : `Re-enabled @${editingUser.username}`)
                      setEditingUser(null)
                      await loadAll()
                    } catch (err) {
                      setEditUserError(err instanceof ApiError ? err.message : 'Could not update account status.')
                    }
                  }}
                >
                  {editingUser.disabledAt ? 'Re-enable Account' : 'Disable Account'}
                </Button>
              )}
              {editingUser.id !== session?.user?.id && (
                <Button
                  size="sm"
                  variant="danger"
                  actionKey={`user:${editingUser?.id}`}
                  onClick={async () => {
                    const ok = await confirm({
                      title: 'Delete user account',
                      message: `Permanently delete user @${editingUser.username}? This cannot be undone.`,
                      confirmLabel: 'Delete User',
                      tone: 'danger',
                    })
                    if (!ok) return
                    try {
                      await api(`${USERS_PATH}/${editingUser.id}`, { method: 'DELETE' })
                      notify.success(`Deleted @${editingUser.username}`)
                      setEditingUser(null)
                      await loadAll()
                    } catch (err) {
                      setEditUserError(err instanceof ApiError ? err.message : 'Could not delete user.')
                    }
                  }}
                >
                  Delete User
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Create / Edit Custom Role Modal */}
      <Modal
        open={roleModal}
        onClose={() => setRoleModal(false)}
        title={editingRoleId ? 'Edit Custom Role' : 'Create Custom Role'}
        wide
        footer={
          <>
            <Button onClick={() => setRoleModal(false)}>Cancel</Button>
            <Button variant="primary" actionKey={`save-role:${editingRoleId}`} onClick={handleSaveRole}>
              {editingRoleId ? 'Save Role' : 'Create Role'}
            </Button>
          </>
        }
      >
        {roleModalError && <Alert tone="danger">{roleModalError}</Alert>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Role Name">
            <input className="fl-input" value={roleName} onChange={e => setRoleName(e.target.value)} placeholder="DocReviewer" />
          </Field>
          <Field label="Capability Scope">
            <select
              className="fl-select"
              value={roleScopeChoice}
              disabled={Boolean(editingRoleId)}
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
            <Button variant="primary" disabled={subType !== 'anyone' && !subId} actionKey="new-binding" onClick={handleCreateBinding}>
              Create Binding
            </Button>
          </>
        }
      >
        {bindingModalError && <Alert tone="danger">{bindingModalError}</Alert>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Subject Kind">
            <select
              className="fl-select"
              value={subType}
              onChange={e => {
                const next = e.target.value as 'user' | 'group' | 'anyone'
                setSubType(next)
                if (next === 'user') setSubId(users[0]?.id ?? '')
                if (next === 'group') setSubId(groups[0]?.id ?? '')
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
          <>
            <DocumentPicker value={bindDocId} onChange={id => { setBindDocId(id); setBindDocReach('self') }} label="Target Document" />
            <Field label="Pages covered">
              <select className="fl-select" value={bindDocReach} onChange={e => setBindDocReach(e.target.value as DocumentReach)}>
                {DOCUMENT_REACHES.map(reach => <option key={reach} value={reach}>{{
                  self: 'This page only', children: 'Direct subpages only', descendants: 'All subpages only',
                  subtree: 'This page and all subpages',
                }[reach]}</option>)}
              </select>
            </Field>
          </>
        )}
      </Modal>
    </AppFrame>
  )
}
