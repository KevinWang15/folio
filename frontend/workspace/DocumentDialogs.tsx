import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { DocumentActionTarget, DocumentTreeNode } from '#shared/documents.ts'
import { ApiError, isAbortError } from '../api.ts'
import { Alert, Button, Field, Icon, LoadingStatus, Modal } from '../ui/index.ts'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { documentMenuKey, moveDestinations, type Destination } from './documentActions.ts'
import { moveDocument, renameDocument } from './documentCommands.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'

interface DialogProps {
  doc: DocumentActionTarget
  onClose: () => void
}

function ActionDialog({ doc, onClose, title, submit, label, disabled, children }: DialogProps & {
  title: string
  submit: () => Promise<void>
  label: string
  disabled: boolean
  children: ReactNode
}) {
  const formId = useId()
  const { busy, onSubmit } = usePendingForm(async () => {
    if (disabled) return
    await submit()
  }, documentMenuKey(doc.id))
  return <Modal open title={title} onClose={() => { if (!busy) onClose() }} footer={<>
    <Button disabled={busy} onClick={onClose}>{msg('Cancel')}</Button>
    <Button variant="primary" type="submit" form={formId} disabled={disabled} busy={busy}>{label}</Button>
  </>}>
    <form id={formId} onSubmit={onSubmit}>
      <fieldset className="fl-doc-action-fields" disabled={busy}>{children}</fieldset>
    </form>
  </Modal>
}

export function RenameDocument({ doc, onClose, shareRef }: DialogProps & { shareRef?: string }) {
  const [title, setTitle] = useState(doc.title)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { input.current?.focus(); input.current?.select() }, [])
  return <ActionDialog doc={doc} onClose={onClose} title={msg('Rename document')} label={msg('Rename')}
    disabled={!title.trim() || title.trim() === doc.title}
    submit={async () => {
      await renameDocument(doc.id, title, shareRef)
      onClose()
    }}>
    <Field label={msg('Document name')}>
      <input ref={input} className="fl-input" value={title} maxLength={240} required onChange={e => setTitle(e.target.value)} />
    </Field>
  </ActionDialog>
}

export function MoveDocument({ doc, onClose }: DialogProps) {
  const { spaces, loadTree } = useWorkspace()
  const [spaceId, setSpaceId] = useState(doc.spaceId)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Destination>()
  const [warning, setWarning] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [tree, setTree] = useState<DocumentTreeNode[]>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const choices = spaces.filter(space => space.id === doc.spaceId || space.canReceiveDoc)
  const current = choices.find(space => space.id === spaceId)
  const name = current?.name ?? msg('Current space')

  useEffect(() => {
    let active = true
    void loadTree(spaceId).then(rows => { if (active) setTree(rows) })
      .catch(err => { if (active && !isAbortError(err)) setFailed(true) })
    return () => { active = false }
  }, [spaceId, retry, loadTree])

  const query = search.trim().toLowerCase()
  const options = tree && moveDestinations(tree, doc.id, name)
    .filter(item => !query || (item.path + ' / ' + item.title).toLowerCase().includes(query))
  const submit = async () => {
    if (!selected) return
    try {
      await moveDocument(doc, {
        targetSpaceId: spaceId, targetParentId: selected.id,
        ...(warning && accepted && { confirmAccessChange: true }),
      })
      onClose()
    } catch (err) {
      setAccepted(false)
      if (err instanceof ApiError && err.code === 'moveConfirmationRequired') {
        setWarning(err.message)
        return
      }
      setWarning('')
      throw err
    }
  }

  return <ActionDialog doc={doc} onClose={onClose} title={msg('Move document')} submit={submit}
    label={warning ? msg('Move and change access') : msg('Move')} disabled={!selected || (!!warning && !accepted)}>
    <p className="fl-small fl-doc-location">{selected
      ? msg('Move “{title}” and its subpages to “{destination}”.', { title: doc.title, destination: (selected.id ? selected.path + ' / ' : '') + selected.title })
      : msg('Move “{title}” and its subpages to a space or under another page.', { title: doc.title })}</p>
    {warning ? <>
      <Alert tone="warning">{warning}</Alert>
      <label className="fl-small"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} /> {msg('I approve this access change')}</label>
      <Button onClick={() => { setWarning(''); setAccepted(false) }}>{msg('Change destination')}</Button>
    </> : <>
      <Field label={msg('Space')}>
        <select className="fl-select" value={spaceId} onChange={e => {
          setSpaceId(e.target.value)
          setTree(undefined)
          setFailed(false)
          setSearch('')
          setSelected(undefined)
        }}>
          {!choices.some(space => space.id === doc.spaceId) && <option value={doc.spaceId}>{msg('Current space')}</option>}
          {choices.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </Field>
      <Field label={msg('Destination')}>
        <input className="fl-input" type="search" placeholder={msg('Find a page or folder')} value={search}
          onChange={e => { setSearch(e.target.value); setSelected(undefined) }} />
      </Field>
      {failed ? <Alert tone="danger" action={<Button size="sm" onClick={() => {
        setFailed(false)
        setRetry(n => n + 1)
      }}>{msg('Retry')}</Button>}>{msg('Could not load destinations.')}</Alert> : !options ? <LoadingStatus>{msg('Loading destinations…')}</LoadingStatus> :
        !options.length ? <p className="fl-muted">{msg('No matching destinations')}</p> :
          <div className="fl-move-options" role="radiogroup" aria-label={msg('Move under')}>
            {options.map(option => {
              const here = doc.spaceId === spaceId && option.id === doc.parentId
              return <label key={option.id ?? 'root'}>
                <input type="radio" name="parent" checked={selected?.id === option.id} disabled={here}
                  onChange={() => setSelected(option)} />
                <Icon name={option.folder ? 'folder' : 'file'} size={16} />
                <span><strong>{option.title}</strong><small>{option.path}{here && ' · ' + msg('Current location')}</small></span>
              </label>
            })}
          </div>}
    </>}
  </ActionDialog>
}
