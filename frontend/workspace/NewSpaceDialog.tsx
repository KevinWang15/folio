import { msg } from '../i18n/messages.ts'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { spacePage } from '#shared/pages.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { useResource } from '../lib/useResource.ts'
import { Alert, Button, Field } from '../ui/index.ts'
import { FormDialog } from './FormDialog.tsx'
import { OrgSelect } from './OrgSelect.tsx'
import { useWorkspace } from './WorkspaceProvider.tsx'

/** Mount while open; each opening starts with an empty form. */
export function NewSpaceDialog({ onClose }: { onClose: () => void }) {
  const { refreshSpaces } = useWorkspace()
  const navigate = useNavigate()
  const orgs = useResource<OrgTreeView>(ORG_PATH, { failure: msg('Could not load organizations.') })
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [orgId, setOrgId] = useState('')
  const orgNodeId = orgId || orgs.data?.rootId || ''

  const submit = async () => {
    const space = await api<{ id: string }>(SPACES_PATH, {
      method: 'POST',
      body: { name: name.trim(), description: description.trim(), orgNodeId },
    })
    onClose()
    await refreshSpaces()
    notify.success(msg('Created space “{name}”', { name: name.trim() }))
    navigate(spacePage(space.id))
  }

  return (
    <FormDialog title={msg('Create space')} submitLabel={msg('Create space')} actionKey="new-space"
      disabled={!name.trim() || !orgNodeId} submit={submit} onClose={onClose}>
      {orgs.error && <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={orgs.reload}>{msg('Retry')}</Button>}>{orgs.error}</Alert>}
      <Field label={msg('Space name')}>
        <input className="fl-input" placeholder={msg('e.g. Security & Compliance')} value={name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label={msg('Description')}>
        <textarea className="fl-textarea" placeholder={msg('What knowledge lives in this space?')} value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      <OrgSelect tree={orgs.data} label={msg('Organization scope')} value={orgNodeId} onChange={setOrgId}
        hint={msg('Spaces under a child org stay private to that org unless explicitly shared.')} />
    </FormDialog>
  )
}
