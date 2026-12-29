import { msg } from '../../i18n/messages.ts'
import { useState } from 'react'
import { GROUPS_PATH, type GroupView, type PersonLookupItem } from '#shared/access.ts'
import { api } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { Alert, Avatar, Button, Field, Icon, LoadingStatus, SearchField } from '../../ui/index.ts'
import { FormDialog } from '../../workspace/FormDialog.tsx'
import { usePeopleLookup } from '../../workspace/usePeopleLookup.ts'

interface DialogProps {
  onClose: () => void
  onSaved: () => void
}

export function GroupDetailsDialog({ group, onClose, onSaved }: DialogProps & { group?: GroupView }) {
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')

  async function save() {
    await api(group ? `${GROUPS_PATH}/${group.id}` : GROUPS_PATH, {
      method: group ? 'PATCH' : 'POST',
      body: { name: name.trim(), description: description.trim() },
    })
    notify.success(group ? msg('Group updated') : msg('Group created'))
    onSaved()
  }

  return (
    <FormDialog title={group ? msg('Edit group') : msg('New group')} submitLabel={group ? msg('Save changes') : msg('Create group')}
      actionKey={group ? `edit-group:${group.id}` : 'new-group'} submit={save} disabled={!name.trim()} onClose={onClose}>
      <Field label={msg('Group name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} maxLength={80} required />
      </Field>
      <Field label={msg('Description')}>
        <textarea className="fl-textarea" value={description} onChange={e => setDescription(e.target.value)}
          maxLength={300} placeholder={msg('What does this group work on?')} />
      </Field>
    </FormDialog>
  )
}

export function AddMemberDialog({ group, onClose, onSaved }: DialogProps & { group: GroupView }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<PersonLookupItem>()
  const lookup = usePeopleLookup(query.replace(/^@/, ''), { excludeGroupId: group.id })
  const results = lookup.items?.filter(item => item.kind === 'user')

  function search(value: string) {
    setQuery(value)
    setSelected(undefined)
  }

  async function save() {
    if (!selected) return
    await api(`${GROUPS_PATH}/${group.id}/members/${selected.id}`, { method: 'PUT' })
    notify.success(msg('Added {name} to {name2}', { name: selected.name, name2: group.name }))
    onSaved()
  }

  return (
    <FormDialog title={msg('Add member')} submitLabel={msg('Add member')}
      actionKey={`add-member:${group.id}`} submit={save} disabled={!selected} onClose={onClose}>
      <p className="fl-muted">{msg('Choose someone to join {name}.', { name: group.name })}</p>
      <SearchField value={query} onChange={search} placeholder={msg('Search by name or username')} maxLength={120} />
      <div className="fl-group-picker" aria-live="polite">
        {lookup.error ? (
          <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={lookup.reload}>{msg('Retry')}</Button>}>
            {lookup.error}
          </Alert>
        ) : !results ? <LoadingStatus>{msg('Looking for people…')}</LoadingStatus>
          : results.length === 0 ? (
            <p className="fl-group__empty fl-muted">{query.trim() ? msg('No matches outside this group.') : msg('No one else to add.')}</p>
          ) : results.map(item => (
            <button type="button" key={item.id} aria-pressed={selected?.id === item.id}
              onClick={() => setSelected(item)} className="fl-group__person">
              <Avatar name={item.name} src={item.avatar} size={32} soft />
              <span>{item.name} <span className="fl-muted fl-small">@{item.handle}</span></span>
              {selected?.id === item.id && <Icon name="check" />}
            </button>
          ))}
      </div>
    </FormDialog>
  )
}
