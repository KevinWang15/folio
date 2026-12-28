import { useCallback, useEffect, useRef, useState } from 'react'
import { GROUPS_PATH, type GroupMemberView, type GroupView } from '#shared/access.ts'
import { api } from '../api.ts'
import { AvatarUploadDialog } from '../components/AvatarUploadDialog.tsx'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import {
  Alert, Avatar, Badge, Button, confirm, EmptyState, FloatingMenu, Icon, IconButton,
  LoadingStatus, SearchField, type MenuEntry,
} from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { AddMemberDialog, GroupDetailsDialog } from './GroupDialogs.tsx'
import { groupDirectory } from './groupDirectory.ts'

type Dialog = { kind: 'details'; group?: GroupView } | { kind: 'avatar' | 'add'; group: GroupView }

export function GroupsPage() {
  const { canGlobal } = useSession()
  const canWrite = canGlobal('group.write')
  const [groups, setGroups] = useState<GroupView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const request = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const result = await api<{ groups: GroupView[] }>(GROUPS_PATH, { signal: controller.signal })
      if (!controller.signal.aborted) {
        setGroups(result.groups)
        setError(null)
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load groups.')
    }
  }, [])

  useEffect(() => {
    document.title = 'Groups — Folio'
    const timer = setTimeout(load, 0)
    return () => { clearTimeout(timer); request.current?.abort() }
  }, [load])

  const close = () => setDialog(null)
  const saved = () => {
    close()
    setSearch('')
    void load()
  }
  const results = groupDirectory(groups ?? [], search)
  return (
    <AppFrame
      topbarLeft={<strong>Groups</strong>}
      topbarRight={canWrite && (
        <Button size="sm" icon="plus" onClick={() => setDialog({ kind: 'details' })}>New group</Button>
      )}
    >
      <div className="fl-page">
        <div className="fl-page__inner fl-groups">
          <header className="fl-groups__intro">
            <div>
              <h1>User groups</h1>
              <p className="fl-muted">Share spaces and documents with everyone in a group.</p>
            </div>
            {!!groups?.length && (
              <SearchField value={search} onChange={setSearch} placeholder="Search groups or members" />
            )}
          </header>

          {error && <Alert tone="danger">
            {error} <Button icon="refresh" size="sm" onClick={load}>Retry</Button>
          </Alert>}
          {!groups && !error && <LoadingStatus>Loading groups…</LoadingStatus>}
          {groups?.length === 0 && !error && (
            <EmptyState icon="users" title="No groups yet"
              description={canWrite ? 'Create a group to start adding people.' : 'Your groups will appear here.'} />
          )}
          {!!groups?.length && !results.length && (
            <EmptyState icon="search" title="No matching groups or members"
              description="Try another group name, person or username." />
          )}
          {results.map(({ group, members }) => (
            <GroupCard key={group.id} group={group} members={members} canWrite={canWrite} open={setDialog} reload={load} />
          ))}
        </div>
      </div>

      {dialog?.kind === 'details' && <GroupDetailsDialog group={dialog.group} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'add' && <AddMemberDialog group={dialog.group} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'avatar' && (
        <AvatarUploadDialog open onClose={close} currentAvatar={dialog.group.avatar} group={dialog.group} onSaved={load} />
      )}
    </AppFrame>
  )
}

function Actions({ label, actionKey, entries }: { label: string; actionKey: string; entries: MenuEntry[] }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  return (
    <>
      <IconButton icon="more" className="fl-group__more" label={label} actionKey={actionKey} showSharedBusy
        aria-haspopup="menu" aria-expanded={!!trigger} onClick={event => setTrigger(trigger ? null : event.currentTarget)} />
      <FloatingMenu anchor={trigger && { element: trigger, placement: 'bottom-end' }} onClose={() => setTrigger(null)}
        entries={entries.map(entry => entry.kind === 'item' ? { ...entry, actionKey } : entry)} />
    </>
  )
}

function GroupCard({ group, members, canWrite, open, reload }: {
  group: GroupView
  members: GroupMemberView[]
  canWrite: boolean
  open: (dialog: Dialog) => void
  reload: () => Promise<void>
}) {
  const path = `${GROUPS_PATH}/${group.id}`
  const avatar = <Avatar name={group.name} src={group.avatar} size={46} shape="square" color="var(--fl-accent-soft)" />
  const changeAvatar = () => open({ kind: 'avatar', group })
  const actions = canWrite || group.canManage

  async function deleteGroup() {
    if (!await confirm({
      title: 'Delete group?',
      message: `Delete “${group.name}”? This cannot be undone. Remove any permissions assigned to this group first.`,
      confirmLabel: 'Delete group',
      tone: 'danger',
    })) return
    await api(path, { method: 'DELETE' })
    notify.success(`Deleted ${group.name}`)
    await reload()
  }

  function memberActions(member: GroupMemberView): MenuEntry[] {
    const entries: MenuEntry[] = []
    if (canWrite) entries.push({
      kind: 'item', id: 'role', icon: member.isManager ? 'user' : 'shield',
      label: member.isManager ? 'Make member' : 'Make manager',
      onSelect: async () => {
        await api(`${path}/managers/${member.id}`, { method: member.isManager ? 'DELETE' : 'PUT' })
        notify.success(member.isManager ? `Removed manager role from ${member.name}` : `Made ${member.name} a manager`)
        await reload()
      },
    })
    if (group.canManage) entries.push({
      kind: 'item', id: 'remove', icon: 'userMinus', label: 'Remove from group', danger: true,
      onSelect: async () => {
        const message = `Remove ${member.name} from “${group.name}”? They’ll lose access granted through this group.`
        if (!await confirm({
          title: 'Remove member?',
          message: member.isManager ? message + ' They’ll still be able to manage the group.' : message,
          confirmLabel: 'Remove member',
          tone: 'danger',
        })) return
        await api(`${path}/members/${member.id}`, { method: 'DELETE' })
        notify.success(`Removed ${member.name} from ${group.name}`)
        await reload()
      },
    })
    return entries
  }

  return (
    <section className="fl-card fl-group" aria-labelledby={`group-${group.id}`}>
      <header className="fl-group__head">
        {canWrite ? (
          <button type="button" className="fl-avatar-trigger fl-avatar-trigger--square"
            aria-label={`Change avatar for ${group.name}`} onClick={changeAvatar}>
            {avatar}
            <span className="fl-avatar-trigger__badge"><Icon name="camera" size={18} /></span>
          </button>
        ) : avatar}
        <div className="fl-group__identity">
          <h2 id={`group-${group.id}`}>{group.name}</h2>
          {group.description && <p className="fl-muted">{group.description}</p>}
        </div>
        {actions && <div className="fl-row fl-group__controls">
          {group.canManage && (
            <Button icon="userPlus" variant="primary" onClick={() => open({ kind: 'add', group })}>Add member</Button>
          )}
          {canWrite && (
            <Actions label={`Actions for ${group.name}`} actionKey={`group:${group.id}`} entries={[
              { kind: 'item', id: 'edit', label: 'Edit group', icon: 'edit', onSelect: () => open({ kind: 'details', group }) },
              { kind: 'item', id: 'avatar', label: 'Change avatar', icon: 'camera', onSelect: changeAvatar },
              { kind: 'sep', id: 'sep' },
              { kind: 'item', id: 'delete', label: 'Delete group', icon: 'trash', danger: true, onSelect: deleteGroup },
            ]} />
          )}
        </div>}
      </header>

      {members.length ? (
        <table className="fl-group__roster" aria-label={`Members of ${group.name}`}>
          <thead>
            <tr>
              <th scope="col">Members <Badge>{members.length === group.memberCount ? group.memberCount : `${members.length} of ${group.memberCount}`}</Badge></th>
              <th scope="col" className="fl-group__username">Username</th>
              <th scope="col" className="fl-group__role">Role</th>
              {actions && <th scope="col" className="fl-group__actions"><span className="fl-sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {members.map(member => (
              <tr key={member.id}>
                <td>
                  <div className="fl-group__person">
                    <Avatar name={member.name} src={member.avatar} size={32} soft />
                    <div>
                      {member.name}
                      <span className="fl-group__handle">@{member.username}</span>
                    </div>
                  </div>
                </td>
                <td className="fl-group__username">@{member.username}</td>
                <td className="fl-group__role">
                  {member.isManager ? <span className="fl-group__manager"><Icon name="shield" size={14} /> Manager</span> : 'Member'}
                </td>
                {actions && <td className="fl-group__actions">
                  <Actions label={`Actions for ${member.name} in ${group.name}`} actionKey={`group-member:${group.id}:${member.id}`}
                    entries={memberActions(member)} />
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="fl-group__empty fl-muted">No members yet</p>}
    </section>
  )
}
