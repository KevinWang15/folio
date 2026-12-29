import { msg } from '../../i18n/messages.ts'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { GROUPS_PATH, PEOPLE_PATH, type GroupView, type PersonLookupItem } from '#shared/access.ts'
import { api } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { Alert, Avatar, Button, Field, Icon, LoadingStatus, Modal, SearchField } from '../../ui/index.ts'
import { usePendingForm } from '../../ui/usePendingAction.ts'

interface DialogProps {
  onClose: () => void
  onSaved: () => void
}

function GroupForm({ title, submitLabel, actionKey, disabled, save, onClose, onSaved, children }: DialogProps & {
  title: string
  submitLabel: string
  actionKey: string
  disabled: boolean
  save: () => Promise<void>
  children: ReactNode
}) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [error, setError] = useState('')
  const { busy, onSubmit } = usePendingForm(async () => {
    if (disabled) return
    setError('')
    try {
      await save()
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : msg('Could not save changes.'))
    }
  }, actionKey)

  // Focus only after the native dialog has opened.
  useEffect(() => { form.current?.querySelector('input')?.focus() }, [])

  return (
    <Modal open title={title} onClose={() => { if (!busy) onClose() }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>{msg('Cancel')}</Button>
        <Button type="submit" form={id} variant="primary" busy={busy} disabled={disabled}>{submitLabel}</Button>
      </>}>
      <form ref={form} id={id} onSubmit={onSubmit} className="fl-group-form" inert={busy} onChange={() => setError('')}>
        {error && <Alert tone="danger">{error}</Alert>}
        {children}
      </form>
    </Modal>
  )
}

export function GroupDetailsDialog({ group, ...dialog }: DialogProps & { group?: GroupView }) {
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')

  async function save() {
    await api(group ? `${GROUPS_PATH}/${group.id}` : GROUPS_PATH, {
      method: group ? 'PATCH' : 'POST',
      body: { name: name.trim(), description: description.trim() },
    })
    notify.success(group ? msg('Group updated') : msg('Group created'))
  }

  return (
    <GroupForm {...dialog} title={group ? msg('Edit group') : msg('New group')} submitLabel={group ? msg('Save changes') : msg('Create group')}
      actionKey={group ? `edit-group:${group.id}` : 'new-group'} save={save} disabled={!name.trim()}>
      <Field label={msg('Group name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} maxLength={80} required />
      </Field>
      <Field label={msg('Description')}>
        <textarea className="fl-textarea" value={description} onChange={e => setDescription(e.target.value)}
          maxLength={300} placeholder={msg('What does this group work on?')} />
      </Field>
    </GroupForm>
  )
}

export function AddMemberDialog({ group, ...dialog }: DialogProps & { group: GroupView }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<PersonLookupItem>()
  const [results, setResults] = useState<PersonLookupItem[]>()
  const [attempt, setAttempt] = useState(0)
  const [lookupError, setLookupError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const qs = new URLSearchParams({ q: query.trim().replace(/^@/, ''), excludeGroupId: group.id })
      try {
        const { items } = await api<{ items: PersonLookupItem[] }>(`${PEOPLE_PATH}?${qs}`, { signal: controller.signal })
        if (!controller.signal.aborted) setResults(items.filter(item => item.kind === 'user'))
      } catch (err) {
        if (!controller.signal.aborted) setLookupError(err instanceof Error ? err.message : msg('Could not load people.'))
      }
    }, 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [group.id, query, attempt])

  function search(value: string) {
    setQuery(value)
    setResults(undefined)
    setSelected(undefined)
    setLookupError('')
  }

  async function save() {
    if (!selected) return
    await api(`${GROUPS_PATH}/${group.id}/members/${selected.id}`, { method: 'PUT' })
    notify.success(msg('Added {name} to {name2}', { name: selected.name, name2: group.name }))
  }

  return (
    <GroupForm {...dialog} title={msg('Add member')} submitLabel={msg('Add member')}
      actionKey={`add-member:${group.id}`} save={save} disabled={!selected}>
      <p className="fl-muted">{msg('Choose someone to join')} <strong>{group.name}</strong>.</p>
      <SearchField value={query} onChange={search} placeholder={msg('Search by name or username')} maxLength={120} />
      <div className="fl-group-picker" aria-live="polite">
        {lookupError ? (
          <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={() => { search(query); setAttempt(n => n + 1) }}>{msg('Retry')}</Button>}>
            {lookupError}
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
    </GroupForm>
  )
}
