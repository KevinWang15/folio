import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { GROUPS_PATH, USERS_PATH, type GroupView, type ManagedUserView } from '#shared/access.ts'
import { api } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, EmptyState, Field, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function GroupsPage() {
  const { canGlobal } = useSession()
  const [groups, setGroups] = useState<GroupView[]>([])
  const [users, setUsers] = useState<ManagedUserView[]>([])
  const [error, setError] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [addingMemberGroup, setAddingMemberGroup] = useState<GroupView | null>(null)
  const [selectedUserId, setSelectedUserId] = useState('')

  const canWrite = canGlobal('group.write')

  const load = useCallback(async () => {
    try {
      const [gRes, uRes] = await Promise.all([
        api<{ groups: GroupView[] }>(GROUPS_PATH),
        api<{ users: ManagedUserView[] }>(USERS_PATH).catch(() => ({ users: [] })),
      ])
      setGroups(gRes.groups)
      setUsers(uRes.users)
      if (uRes.users[0]) setSelectedUserId(prev => prev || uRes.users[0]!.id)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load groups')
    }
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => { active = false }
  }, [load])

  return (
    <AppFrame
      topbarLeft={<strong>Groups</strong>}
      topbarRight={
        canWrite && (
          <Button size="sm" variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>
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

          {groups.length === 0 ? (
            <EmptyState icon="users" title="No groups yet" description="Create a group to grant team-wide access to Wiki spaces and documents." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {groups.map(group => (
                <section key={group.id} className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong>{group.name}</strong>
                        <Badge tone="accent">{group.memberCount} member(s)</Badge>
                      </div>
                      {group.description && <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{group.description}</p>}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button size="sm" icon="plus" onClick={() => setAddingMemberGroup(group)}>Add Member</Button>
                      {canWrite && (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            try {
                              await api(`${GROUPS_PATH}/${group.id}`, { method: 'DELETE' })
                              toast.success(`Deleted ${group.name}`)
                              await load()
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : 'Delete failed')
                            }
                          }}
                        >
                          Delete
                        </Button>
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
                          <button
                            type="button"
                            style={{ background: 'none', border: 0, cursor: 'pointer', color: 'var(--fl-text-muted)', fontSize: '0.75rem' }}
                            title={m.isManager ? 'Demote manager' : 'Promote to group manager'}
                            onClick={async () => {
                              await api(`${GROUPS_PATH}/${group.id}/managers/${m.id}`, {
                                method: m.isManager ? 'DELETE' : 'PUT',
                              }).catch(err => toast.error(err instanceof Error ? err.message : 'Failed'))
                              await load()
                            }}
                          >
                            {m.isManager ? '↓' : '★'}
                          </button>
                          <button
                            type="button"
                            style={{ background: 'none', border: 0, cursor: 'pointer', color: 'var(--fl-danger)', fontSize: '0.8rem' }}
                            title="Remove member"
                            onClick={async () => {
                              await api(`${GROUPS_PATH}/${group.id}/members/${m.id}`, { method: 'DELETE' })
                                .catch(err => toast.error(err instanceof Error ? err.message : 'Failed'))
                              await load()
                            }}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))}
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
              disabled={!name.trim()}
              onClick={async () => {
                try {
                  await api(GROUPS_PATH, { method: 'POST', body: { name: name.trim(), description: desc.trim() } })
                  setCreateOpen(false)
                  setName('')
                  setDesc('')
                  toast.success('Group created')
                  await load()
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Create failed')
                }
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <Field label="Group Name">
          <input className="fl-input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Platform Architects" autoFocus />
        </Field>
        <Field label="Description">
          <input className="fl-input" value={desc} onChange={e => setDesc(e.target.value)} placeholder="Purpose of this group" />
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
              disabled={!selectedUserId}
              onClick={async () => {
                if (!addingMemberGroup) return
                try {
                  await api(`${GROUPS_PATH}/${addingMemberGroup.id}/members/${selectedUserId}`, { method: 'PUT' })
                  setAddingMemberGroup(null)
                  toast.success('Member added')
                  await load()
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Failed to add member')
                }
              }}
            >
              Add Member
            </Button>
          </>
        }
      >
        <Field label="User">
          <select className="fl-select" value={selectedUserId} onChange={e => setSelectedUserId(e.target.value)}>
            {users.map(u => (
              <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>
            ))}
          </select>
        </Field>
      </Modal>
    </AppFrame>
  )
}
