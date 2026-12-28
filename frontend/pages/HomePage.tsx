import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { notify } from '../lib/notify.ts'
import { TEMPLATES_PATH, type DocumentTemplateView } from '#shared/documents.ts'
import { DocumentList } from './DocumentList.tsx'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { api, isAbortError } from '../api.ts'
import { Invitations } from './InvitationsPage.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Alert, Badge, Button, Field, FloatingMenu, Icon, IconButton, Modal } from '../ui/index.ts'
import { useCreatePage } from '../workspace/documentCommands.ts'
import { newPageKey } from '../workspace/documentActions.ts'
import { usePageImport } from '../workspace/usePageImport.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

export function HomePage() {
  const { session, canAnyOrg, canGlobal } = useSession()
  const { create } = useCreatePage()
  const { spaces, refreshSpaces } = useWorkspace()
  const navigate = useNavigate()
  const [templates, setTemplates] = useState<DocumentTemplateView[]>([])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [createMenu, setCreateMenu] = useState<HTMLButtonElement | null>(null)
  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [spaceModalError, setSpaceModalError] = useState<string | null>(null)
  const [orgs, setOrgs] = useState<OrgTreeView | null>(null)
  const [spaceName, setSpaceName] = useState('')
  const [spaceDesc, setSpaceDesc] = useState('')
  const [spaceOrgId, setSpaceOrgId] = useState('')
  const importInputRef = useRef<HTMLInputElement>(null)

  usePageTitle(msg('Home'))

  const signedInUserId = session?.user?.id ?? null
  const canReadTemplates = canGlobal('template.read')

  useEffect(() => {
    if (!signedInUserId || !canReadTemplates) return
    const abort = new AbortController()
    void api<{ templates: DocumentTemplateView[] }>(TEMPLATES_PATH, { signal: abort.signal })
      .then(res => { if (!abort.signal.aborted) setTemplates(res.templates) })
      .catch(() => undefined)
    return () => abort.abort()
  }, [signedInUserId, canReadTemplates])

  const defaultSpace = spaces.find(s => s.kind === 'personal' && s.canCreateDoc) ?? spaces.find(s => s.canCreateDoc)
  const defaultSpaceId = defaultSpace?.id

  const createKey = defaultSpaceId ? newPageKey(defaultSpaceId) : undefined
  const importing = usePageImport()

  const handleQuickCreate = (templateId?: string) => {
    if (defaultSpaceId) return create({ spaceId: defaultSpaceId, templateId })
  }

  const openCreateSpace = async () => {
    setSpaceModalError(null)
    setNewSpaceOpen(true)
    setOrgs(null)
    try {
      const tree = await api<OrgTreeView>(ORG_PATH)
      setOrgs(tree)
      setSpaceOrgId(current => tree.nodes.some(node => node.id === current) ? current : tree.rootId)
    } catch (error) {
      if (isAbortError(error)) return
      const message = msg('Could not load organizations. Reopen this dialog to try again.')
      setSpaceModalError(message)
      notify.error(message)
    }
  }

  const submitNewSpace = async () => {
    if (!orgs || !spaceName.trim() || !spaceOrgId) return
    setSpaceModalError(null)
    try {
      const sp = await api<{ id: string }>(SPACES_PATH, {
        method: 'POST',
        body: { name: spaceName.trim(), description: spaceDesc.trim(), orgNodeId: spaceOrgId },
      })
      setNewSpaceOpen(false)
      setSpaceName('')
      setSpaceDesc('')
      await refreshSpaces()
      notify.success(msg('Created Wiki space'))
      navigate(`/spaces/${sp.id}`)
    } catch (err) {
      if (isAbortError(err)) return
      const message = err instanceof Error ? err.message : msg('Failed to create space')
      setSpaceModalError(message)
      notify.error(message)
    }
  }

  return (
    <AppFrame
      topbarLeft={<h1 className="fl-topbar__title fl-home-title">{msg('Home')}</h1>}
      topbarRight={
        session?.user ? (
          <div className="fl-split">
            <Button size="sm" variant="primary" icon="plus" aria-label={msg('New Doc')} title={msg('New Doc')} disabled={!defaultSpaceId} actionKey={createKey} onClick={() => handleQuickCreate()}>
              <span className="fl-home-create-label">{msg('New Doc')}</span>
            </Button>
            <IconButton size="sm" variant="primary" icon="chevronDown" label={msg('More ways to create')} busy={importing.busy}
              aria-haspopup="menu" aria-expanded={!!createMenu} onClick={event => setCreateMenu(createMenu ? null : event.currentTarget)} />
            <FloatingMenu anchor={createMenu && { element: createMenu, placement: 'bottom-end' }} onClose={() => setCreateMenu(null)} entries={[
              ...(templates.length ? [{ kind: 'item' as const, id: 'template', icon: 'template' as const, label: msg('Start from a template…'),
                disabled: !defaultSpaceId, onSelect: () => setTemplatesOpen(true) }] : []),
              { kind: 'item', id: 'import', icon: 'upload', label: msg('Import Markdown…'), disabled: !defaultSpaceId,
                onSelect: () => importInputRef.current?.click() },
              ...(canAnyOrg('space.create') ? [{ kind: 'sep' as const, id: 'sep' }, {
                kind: 'item' as const, id: 'space', icon: 'book' as const, label: msg('New space…'), onSelect: () => openCreateSpace(),
              }] : []),
            ]} />
          </div>
        ) : null
      }
    >
      <input
        ref={importInputRef}
        type="file"
        accept=".md,.markdown,.txt"
        style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f && defaultSpaceId) importing.pick(f, defaultSpaceId)
        }}
      />

      {importing.ui}
      <div className="fl-page fl-drive" {...importing.bind(defaultSpace)}>
        <div className="fl-page__inner">
          {session?.user && <Invitations key={session.user.id} />}
          <DocumentList view="home" />
        </div>
      </div>

      <Modal open={templatesOpen} onClose={() => setTemplatesOpen(false)} title={msg('Start from a template')} wide>
        <div className="fl-home-templates">
          {templates.map(tpl => (
            <ActionButton
              disabled={!defaultSpaceId}
              actionKey={`template:${defaultSpaceId}:${tpl.id}`}
              key={tpl.id}
              type="button"
              className="fl-card fl-card--interactive fl-template-card"
              onClick={() => handleQuickCreate(tpl.id)}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <Icon name="template" size={17} style={{ color: 'var(--fl-accent)' }} />
                <Badge>{tpl.category}</Badge>
              </div>
              <div style={{ fontWeight: 620, fontSize: '0.9rem' }}>{tpl.title}</div>
              <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{tpl.description}</p>
            </ActionButton>
          ))}
        </div>
      </Modal>

      <Modal
        open={newSpaceOpen}
        onClose={() => setNewSpaceOpen(false)}
        title={msg('Create Knowledge Space')}
        footer={
          <>
            <Button onClick={() => setNewSpaceOpen(false)}>{msg('Cancel')}</Button>
            <Button variant="primary" disabled={!orgs || !spaceName.trim() || !spaceOrgId} actionKey="new-space" onClick={submitNewSpace}>
              {msg('Create Space')}</Button>
          </>
        }
      >
        {spaceModalError && <Alert tone="danger">{spaceModalError}</Alert>}
        <Field label={msg('Space name')}>
          <input className="fl-input" placeholder={msg('e.g. Security & Compliance')} value={spaceName} onChange={e => setSpaceName(e.target.value)} />
        </Field>
        <Field label={msg('Description')}>
          <textarea className="fl-textarea" placeholder={msg('What knowledge lives in this space?')} value={spaceDesc} onChange={e => setSpaceDesc(e.target.value)} />
        </Field>
        <Field label={msg('Organization scope')} hint={msg('Spaces under a child org stay private to that org unless explicitly shared.')}>
          <select className="fl-select" value={spaceOrgId} onChange={e => setSpaceOrgId(e.target.value)}>
            {orgs?.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
          </select>
        </Field>
      </Modal>
    </AppFrame>
  )
}
