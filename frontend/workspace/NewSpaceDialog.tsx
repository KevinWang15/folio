import { msg } from '../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { api, isAbortError } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { Alert, Button, Field, Modal } from '../ui/index.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'

/** Mount while open; each opening starts with an empty form. */
export function NewSpaceDialog({ onClose }: { onClose: () => void }) {
  const { refreshSpaces } = useWorkspace()
  const navigate = useNavigate()
  const [orgs, setOrgs] = useState<OrgTreeView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [orgId, setOrgId] = useState('')

  useEffect(() => {
    const abort = new AbortController()
    api<OrgTreeView>(ORG_PATH, { signal: abort.signal })
      .then(tree => {
        setOrgs(tree)
        setOrgId(current => tree.nodes.some(node => node.id === current) ? current : tree.rootId)
      })
      .catch(err => {
        if (isAbortError(err)) return
        setError(msg('Could not load organizations. Reopen this dialog to try again.'))
      })
    return () => abort.abort()
  }, [])

  const submit = async () => {
    if (!orgs || !name.trim() || !orgId) return
    setError(null)
    try {
      const space = await api<{ id: string }>(SPACES_PATH, {
        method: 'POST',
        body: { name: name.trim(), description: description.trim(), orgNodeId: orgId },
      })
      onClose()
      await refreshSpaces()
      notify.success(msg('Created space “{name}”', { name: name.trim() }))
      navigate(`/spaces/${space.id}`)
    } catch (err) {
      if (isAbortError(err)) return
      setError(err instanceof Error ? err.message : msg('Failed to create space'))
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={msg('Create space')}
      footer={
        <>
          <Button onClick={onClose}>{msg('Cancel')}</Button>
          <Button variant="primary" disabled={!orgs || !name.trim() || !orgId} actionKey="new-space" onClick={submit}>
            {msg('Create space')}</Button>
        </>
      }
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label={msg('Space name')}>
        <input className="fl-input" placeholder={msg('e.g. Security & Compliance')} value={name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label={msg('Description')}>
        <textarea className="fl-textarea" placeholder={msg('What knowledge lives in this space?')} value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      <Field label={msg('Organization scope')} hint={msg('Spaces under a child org stay private to that org unless explicitly shared.')}>
        <select className="fl-select" value={orgId} onChange={e => setOrgId(e.target.value)}>
          {orgs?.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
        </select>
      </Field>
    </Modal>
  )
}
