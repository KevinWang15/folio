import { useCallback, useEffect, useState } from 'react'
import { notify } from '../lib/notify.ts'
import { GROUPS_PATH, PEOPLE_PATH, type GroupView, type PersonLookupItem } from '#shared/access.ts'
import { api, ApiError } from '../api.ts'
import { AvatarUploadDialog } from '../components/AvatarUploadDialog.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Alert, Avatar, Badge, Button, confirm, EmptyState, Field, LoadingStatus, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function GroupsPage() {
  const { session, canGlobal } = useSession()
  const [groups, setGroups] = useState<GroupView[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')

  const [editingGroup, setEditingGroup] = useState<GroupView | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [avatarGroup, setAvatarGroup] = useState<GroupView | null>(null)

  const [addingMemberGroup, setAddingMemberGroup] = useState<GroupView | null>(null)
  const [memberQuery, setMemberQuery] = useState('')
  const [candidates, setCandidates] = useState<PersonLookupItem[]>([])
  const [selectedCandidate, setSelectedCandidate] = useState<PersonLookupItem | null>(null)
  const [memberError, setMemberError] = useState<string | null>(null)

  const canWrite = canGlobal('group.write')

  useEffect(() => {
    document.title = 'Groups — Folio'
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const gRes = await api<{ groups: GroupView[] }>(GROUPS_PATH, { signal })
      if (!signal?.aborted) {
        setGroups(gRes.groups)
        setError(null)
      }
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : 'Could not load groups')
      }
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void load(abort.signal) })
    return () => abort.abort()
  }, [load])

  // Query PEOPLE_PATH with excludeGroupId so delegated group managers (without global user.read) can pick members cleanly.
  useEffect(() => {
    if (!addingMemberGroup) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        q: memberQuery.trim(),
        excludeGroupId: addingMemberGroup.id,
      })
      void api<{ items: PersonLookupItem[] }>(`${PEOPLE_PATH}?${qs.toString()}`, { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setCandidates(res.items.filter(item => item.kind === 'user')) })
        .catch(() => { if (!abort.signal.aborted) setCandidates([]) })
    }, 150)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [addingMemberGroup, memberQuery])

  return (
    <AppFrame
      topbarLeft={<strong>Groups</strong>}
      topbarRight={
        canWrite && (
          <Button
            size="sm"
            variant="primary"
            icon="plus"
            onClick={() => {
              setCreateError(null)
              setCreateOpen(true)
            }}
          >
            New Group
          </Button>
        )
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 920 }}>
          <div>
            <h1>User Groups</h1>
            <p className="fl-muted fl-small">
              Organize people into cross-functional teams for Space and Document permission bindings. Group managers can maintain membership under the <code>managerIsPrincipal</code> condition.
            </p>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}

          {!groups ? (error ? null : <LoadingStatus>Loading groups…</LoadingStatus>) : groups.length === 0 ? (
            <EmptyState icon="users" title="No groups yet" description="Create a group to grant team-wide access to Wiki spaces and documents." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {groups.map(group => {
                const canManage = canWrite || Boolean(session?.user?.id && group.managerIds.includes(session.user.id))
                return (
                <section key={group.id} className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                      <button
                        type="button"
                        className="fl-avatar-trigger fl-avatar-trigger--square"
                        disabled={!canWrite}
                        onClick={() => setAvatarGroup(group)}
                        title={canWrite ? `Change avatar for ${group.name}` : group.name}
                        aria-label={`Change avatar for ${group.name}`}
                      >
                        <Avatar name={group.name} src={group.avatar} size={40} shape="square" />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong>{group.name}</strong>
                          <Badge tone="accent">{group.memberCount} member(s)</Badge>
                        </div>
                        {group.description && <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{group.description}</p>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {canManage && (
                        <Button
                          size="sm"
                          icon="plus"
                          onClick={() => {
                            setAddingMemberGroup(group)
                            setMemberQuery('')
                            setCandidates([])
                            setSelectedCandidate(null)
                            setMemberError(null)
                          }}
                        >
                          Add Member
                        </Button>
                      )}
                      {canWrite && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon="camera"
                            onClick={() => setAvatarGroup(group)}
                          >
                            Avatar
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditingGroup(group)
                              setEditName(group.name)
                              setEditDesc(group.description)
                              setEditError(null)
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              const ok = await confirm({
                                title: 'Delete group',
                                message: `Delete group "${group.name}"? Groups referenced by active role bindings must have their bindings removed first.`,
                                confirmLabel: 'Delete Group',
                                tone: 'danger',
                              })
                              if (!ok) return
                              try {
                                await api(`${GROUPS_PATH}/${group.id}`, { method: 'DELETE' })
                                notify.success(`Deleted ${group.name}`)
                                await load()
                              } catch (err) {
                                notify.error(err instanceof Error ? err.message : 'Delete failed')
                              }
                            }}
                          >
                            Delete
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {group.members && group.members.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {group.members.map(m => (
                        <div
                          key={m.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '4px 8px',
                            borderRadius: 'var(--fl-radius-pill)',
                            border: '1px solid var(--fl-border)',
                            background: 'var(--fl-bg-subtle)',
                            fontSize: '0.82rem',
                          }}
                        >
                          <Avatar name={m.name} src={m.avatar} size={20} />
                          <span>{m.name}</span>
                          {m.isManager && <Badge tone="warning">Manager</Badge>}
                          {canWrite && (
                            <ActionButton
                              actionKey={`group-member:${group.id}:${m.id}`}
                              className="fl-pill-action"
                              title={m.isManager ? 'Demote manager' : 'Promote to group manager'}
                              aria-label={m.isManager ? `Demote ${m.name} from manager` : `Promote ${m.name} to manager`}
                              onClick={async () => {
                                try {
                                  await api(`${GROUPS_PATH}/${group.id}/managers/${m.id}`, {
                                    method: m.isManager ? 'DELETE' : 'PUT',
                                  })
                                  await load()
                                } catch (err) {
                                  notify.error(err instanceof Error ? err.message : 'Failed')
                                }
                              }}
                              leading={m.isManager ? '↓' : '★'}
                            />
                          )}
                          {canManage && (
                            <ActionButton
                              actionKey={`group-member:${group.id}:${m.id}`}
                              className="fl-pill-action fl-pill-action--danger"
                              title="Remove member"
                              aria-label={`Remove ${m.name} from ${group.name}`}
                              onClick={async () => {
                                const ok = await confirm({
                                  title: 'Remove member',
                                  message: `Remove ${m.name} from "${group.name}"?`,
                                  confirmLabel: 'Remove',
                                  tone: 'danger',
                                })
                                if (!ok) return
                                try {
                                  await api(`${GROUPS_PATH}/${group.id}/members/${m.id}`, { method: 'DELETE' })
                                  await load()
                                } catch (err) {
                                  notify.error(err instanceof Error ? err.message : 'Failed')
                                }
                              }}
                              leading="×"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Group"
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              actionKey="new-group"
              disabled={!name.trim()}
              onClick={async () => {
                setCreateError(null)
                try {
                  await api(GROUPS_PATH, { method: 'POST', body: { name: name.trim(), description: desc.trim() } })
                  setCreateOpen(false)
                  setName('')
                  setDesc('')
                  notify.success('Group created')
                  await load()
                } catch (err) {
                  setCreateError(err instanceof ApiError ? err.message : 'Create failed.')
                }
              }}
            >
              Create
            </Button>
          </>
        }
      >
        {createError && <Alert tone="danger">{createError}</Alert>}
        <Field label="Group Name">
          <input className="fl-input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Platform Architects" autoFocus />
        </Field>
        <Field label="Description">
          <input className="fl-input" value={desc} onChange={e => setDesc(e.target.value)} placeholder="Purpose of this group" />
        </Field>
      </Modal>

      <Modal
        open={Boolean(editingGroup)}
        onClose={() => setEditingGroup(null)}
        title={editingGroup ? `Edit Group: ${editingGroup.name}` : 'Edit Group'}
        footer={
          <>
            <Button onClick={() => setEditingGroup(null)}>Cancel</Button>
            <Button
              variant="primary"
              actionKey={`edit-group:${editingGroup?.id}`}
              disabled={!editName.trim()}
              onClick={async () => {
                if (!editingGroup) return
                setEditError(null)
                try {
                  await api(`${GROUPS_PATH}/${editingGroup.id}`, {
                    method: 'PATCH',
                    body: { name: editName.trim(), description: editDesc.trim() },
                  })
                  setEditingGroup(null)
                  notify.success('Group updated')
                  await load()
                } catch (err) {
                  setEditError(err instanceof ApiError ? err.message : 'Update failed.')
                }
              }}
            >
              Save Changes
            </Button>
          </>
        }
      >
        {editError && <Alert tone="danger">{editError}</Alert>}
        <Field label="Group Name">
          <input className="fl-input" value={editName} onChange={e => setEditName(e.target.value)} autoFocus />
        </Field>
        <Field label="Description">
          <input className="fl-input" value={editDesc} onChange={e => setEditDesc(e.target.value)} />
        </Field>
      </Modal>

      <Modal
        open={Boolean(addingMemberGroup)}
        onClose={() => setAddingMemberGroup(null)}
        title={addingMemberGroup ? `Add Member to ${addingMemberGroup.name}` : 'Add Member'}
        footer={
          <>
            <Button onClick={() => setAddingMemberGroup(null)}>Cancel</Button>
            <Button
              variant="primary"
              actionKey={`add-member:${addingMemberGroup?.id}`}
              disabled={!selectedCandidate}
              onClick={async () => {
                if (!addingMemberGroup || !selectedCandidate) return
                setMemberError(null)
                try {
                  await api(`${GROUPS_PATH}/${addingMemberGroup.id}/members/${selectedCandidate.id}`, { method: 'PUT' })
                  setAddingMemberGroup(null)
                  notify.success(`Added ${selectedCandidate.name}`)
                  await load()
                } catch (err) {
                  setMemberError(err instanceof ApiError ? err.message : 'Failed to add member.')
                }
              }}
            >
              Add Member
            </Button>
          </>
        }
      >
        {memberError && <Alert tone="danger">{memberError}</Alert>}
        <Field label="Search person">
          <input
            className="fl-input"
            placeholder="Filter by name or username…"
            value={selectedCandidate ? `${selectedCandidate.name} (@${selectedCandidate.handle})` : memberQuery}
            onChange={e => {
              setSelectedCandidate(null)
              setMemberQuery(e.target.value)
            }}
            autoFocus
          />
        </Field>
        {!selectedCandidate && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
            {candidates.length === 0 ? (
              <p className="fl-muted fl-small">No eligible users found.</p>
            ) : (
              candidates.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="fl-menu__item"
                  onClick={() => setSelectedCandidate(item)}
                >
                  <Avatar name={item.name} src={item.avatar} size={22} />
                  <strong>{item.name}</strong>
                  <span className="fl-faint fl-small">@{item.handle}</span>
                </button>
              ))
            )}
          </div>
        )}
      </Modal>

      <AvatarUploadDialog
        key={avatarGroup?.id ?? 'none'}
        open={Boolean(avatarGroup)}
        onClose={() => setAvatarGroup(null)}
        currentAvatar={avatarGroup?.avatar}
        group={avatarGroup ? { id: avatarGroup.id, name: avatarGroup.name } : undefined}
        onSaved={() => { void load() }}
      />
    </AppFrame>
  )
}
