import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { notify } from '../lib/notify.ts'
import { TEMPLATES_PATH, type DocumentTemplateView } from '#shared/documents.ts'
import { DocumentList } from './DocumentList.tsx'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { api, isAbortError } from '../api.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { Invitations } from './InvitationsPage.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Alert, Badge, Button, Field, Icon, Modal } from '../ui/index.ts'
import { newPageKey } from '../workspace/documentActions.ts'
import { usePageImport } from '../workspace/usePageImport.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

export function HomePage() {
  const { session, canAnyOrg, canGlobal } = useSession()
  const { spaces, createDoc, refreshSpaces, setSearchOpen } = useWorkspace()
  const askHost = useAskHost()
  const navigate = useNavigate()
  const [templates, setTemplates] = useState<DocumentTemplateView[]>([])
  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [spaceModalError, setSpaceModalError] = useState<string | null>(null)
  const [orgs, setOrgs] = useState<OrgTreeView | null>(null)
  const [spaceName, setSpaceName] = useState('')
  const [spaceDesc, setSpaceDesc] = useState('')
  const [spaceOrgId, setSpaceOrgId] = useState('')
  const importInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = 'Home — Folio'
  }, [])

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

  const handleQuickCreate = async (templateId?: string) => {
    if (!defaultSpaceId) {
      notify.error('No writable space available')
      return
    }
    try {
      const created = await createDoc({ spaceId: defaultSpaceId, templateId })
      navigate(`/docs/${created.id}`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Failed to create document')
    }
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
      const message = 'Could not load organizations. Reopen this dialog to try again.'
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
      notify.success('Created Wiki space')
      navigate(`/spaces/${sp.id}`)
    } catch (err) {
      if (isAbortError(err)) return
      const message = err instanceof Error ? err.message : 'Failed to create space'
      setSpaceModalError(message)
      notify.error(message)
    }
  }

  return (
    <AppFrame
      topbarLeft={<span className="fl-topbar__title">Home</span>}
      topbarRight={
        session?.user ? (
          <>
            <Button size="sm" icon="upload" title="You can also drop Markdown and text files onto Home" className="fl-hide-mobile" disabled={!defaultSpaceId} busy={importing.busy} onClick={() => importInputRef.current?.click()}>Import .md</Button>
            {canAnyOrg('space.create') && (
              <Button size="sm" icon="book" className="fl-hide-mobile" onClick={() => openCreateSpace()}>New Space</Button>
            )}
            <Button size="sm" variant="primary" icon="plus" disabled={!defaultSpaceId} actionKey={createKey} onClick={() => handleQuickCreate()}>New Doc</Button>
          </>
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
      <div className="fl-page" {...importing.bind(defaultSpace)}>
        <div className="fl-page__inner">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 16 }}>
            <div>
              <h1 style={{ fontSize: '1.65rem', fontWeight: 720 }}>
                {session?.user ? `Welcome back, ${session.user.givenName ?? session.user.name}` : 'Welcome to Folio'}
              </h1>
              <p className="fl-muted" style={{ marginTop: 4 }}>
                Collaborative Markdown docs, structured Wiki spaces, tracked changes, and cross-lingual AI search.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button icon="search" onClick={() => setSearchOpen(true)}>Search workspace</Button>
              {canGlobal('ai.use') && (
                <Button variant="primary" icon="sparkles" onClick={() => askHost.openFloating()}>Ask AI</Button>
              )}
            </div>
          </div>

          {session?.user && <Invitations key={session.user.id} />}
          {!session?.user ? (
            <div className="fl-card" style={{ padding: 28, textAlign: 'center' }}>
              <h2>Sign in to access your documents &amp; Wiki spaces</h2>
              <p className="fl-muted" style={{ margin: '8px 0 16px' }}>
                Supports Single Sign-On (OIDC) and local password authentication.
              </p>
              <Button variant="primary" size="lg" onClick={() => navigate('/login')}>Sign in to Folio</Button>
            </div>
          ) : (
            <>
              {/* Quick Template Strip */}
              {templates.length > 0 && (
                <section>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <h2 style={{ fontSize: '0.94rem', fontWeight: 640 }}>Start from a Template</h2>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 }}>
                    {templates.slice(0, 4).map(tpl => (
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
                </section>
              )}

              <section>
                <div className="fl-drive-heading">
                  <h2>Recent documents</h2>
                  <Link to="/recent">View all <Icon name="chevronRight" size={14} /></Link>
                </div>
                <DocumentList view="recent" preview />
              </section>
            </>
          )}
        </div>
      </div>

      <Modal
        open={newSpaceOpen}
        onClose={() => setNewSpaceOpen(false)}
        title="Create Knowledge Space"
        footer={
          <>
            <Button onClick={() => setNewSpaceOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={!orgs || !spaceName.trim() || !spaceOrgId} actionKey="new-space" onClick={submitNewSpace}>
              Create Space
            </Button>
          </>
        }
      >
        {spaceModalError && <Alert tone="danger">{spaceModalError}</Alert>}
        <Field label="Space name">
          <input className="fl-input" placeholder="e.g. Security & Compliance" value={spaceName} onChange={e => setSpaceName(e.target.value)} />
        </Field>
        <Field label="Description">
          <textarea className="fl-textarea" placeholder="What knowledge lives in this space?" value={spaceDesc} onChange={e => setSpaceDesc(e.target.value)} />
        </Field>
        <Field label="Organization scope" hint="Spaces under a child org stay private to that org unless explicitly shared.">
          <select className="fl-select" value={spaceOrgId} onChange={e => setSpaceOrgId(e.target.value)}>
            {orgs?.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
          </select>
        </Field>
      </Modal>
    </AppFrame>
  )
}
