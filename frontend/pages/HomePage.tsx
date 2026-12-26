import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { notify } from '../lib/notify.ts'
import {
  DOCS_PATH,
  docPath,
  FAVORITES_PATH,
  TEMPLATES_PATH,
  type DocumentSummary,
  type DocumentTemplateView,
} from '#shared/documents.ts'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { api, ApiError, isAbortError } from '../api.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Alert, Badge, LoadingStatus, Button, confirm, EmptyState, Field, Icon, IconButton, Modal, Tabs } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { favoriteKey, newPageKey } from '../workspace/documentActions.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

type HomeTab = 'recent' | 'favorites' | 'shared' | 'trash'
const VALID_TABS = new Set<HomeTab>(['recent', 'favorites', 'shared', 'trash'])

export function HomePage() {
  const { session, canAnyOrg, canGlobal } = useSession()
  const { spaces, createDoc, refreshSpaces, refreshTree, setSearchOpen } = useWorkspace()
  const askHost = useAskHost()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const rawTab = searchParams.get('tab') as HomeTab | null
  const tab: HomeTab = rawTab && VALID_TABS.has(rawTab) ? rawTab : 'recent'

  const setTab = (next: HomeTab) => {
    setSearchParams(next === 'recent' ? {} : { tab: next }, { replace: true })
  }

  const [docs, setDocs] = useState<DocumentSummary[]>([])
  const [templates, setTemplates] = useState<DocumentTemplateView[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [spaceModalError, setSpaceModalError] = useState<string | null>(null)
  const [orgs, setOrgs] = useState<OrgTreeView | null>(null)
  const [spaceName, setSpaceName] = useState('')
  const [spaceDesc, setSpaceDesc] = useState('')
  const [spaceOrgId, setSpaceOrgId] = useState('')
  const importInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = 'Home & Drive — Folio'
  }, [])

  const loadAbortRef = useRef<AbortController | null>(null)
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

  const loadList = useCallback(async () => {
    loadAbortRef.current?.abort()
    if (!signedInUserId) {
      setDocs([])
      setLoading(false)
      return
    }
    const abort = new AbortController()
    loadAbortRef.current = abort
    setLoading(true)
    setLoadError(null)
    const timeout = AbortSignal.timeout(15_000)
    try {
      const docsRes = await api<{ documents: DocumentSummary[] }>(`${DOCS_PATH}?view=${tab}`, { signal: AbortSignal.any([abort.signal, timeout]) })
      if (abort.signal.aborted) return
      setDocs(docsRes.documents)
    } catch (err) {
      if (!abort.signal.aborted) {
        setDocs([])
        setLoadError(timeout.aborted ? 'Loading documents timed out.' : err instanceof ApiError ? err.message : 'Failed to load documents.')
      }
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }, [signedInUserId, tab])

  // Mutations can finish after a tab change. Refresh only the currently mounted list.
  const currentList = useRef<(() => Promise<void>) | null>(null)
  useEffect(() => {
    currentList.current = loadList
    let active = true
    void Promise.resolve().then(() => { if (active) void loadList() })
    return () => {
      active = false
      currentList.current = null
      loadAbortRef.current?.abort()
    }
  }, [loadList])

  const docsKey = pageKey('home-docs', tab)
  usePageData(
    docsKey,
    useCallback(
      () => ({
        view: tab,
        documents: docs.map(d => ({
          id: d.id,
          title: d.title,
          spaceName: d.spaceName,
          ownerName: d.ownerName,
          wordCount: d.wordCount,
          updatedAt: d.updatedAt,
        })),
      }),
      [tab, docs],
    ),
  )

  const defaultSpaceId = spaces.find(s => s.kind === 'personal')?.id ?? spaces.find(s => s.canCreateDoc)?.id

  const createKey = defaultSpaceId ? newPageKey(defaultSpaceId) : undefined
  const importing = usePendingAction(`import:${defaultSpaceId}`)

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

  const handleImportMarkdown = async (file: File) => {
    if (!defaultSpaceId) return
    const text = await file.text()
    const title = file.name.replace(/\.(md|markdown|txt)$/i, '') || 'Imported Document'
    try {
      const created = await createDoc({ spaceId: defaultSpaceId, title, markdown: text })
      notify.success(`Imported "${title}"`)
      navigate(`/docs/${created.id}`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Import failed')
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
      topbarLeft={<span className="fl-topbar__title">Home &amp; Drive</span>}
      topbarRight={
        session?.user ? (
          <>
            <Button size="sm" icon="upload" className="fl-hide-mobile" disabled={!defaultSpaceId} busy={importing.busy} onClick={() => importInputRef.current?.click()}>Import .md</Button>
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
          if (f) importing.run(() => handleImportMarkdown(f))
        }}
      />

      <div className="fl-page">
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

              {/* Documents Drive Table */}
              <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }} {...pageDataContext(`Home documents (${tab})`, docsKey)}>
                <Tabs<HomeTab>
                  value={tab}
                  onChange={setTab}
                  ariaLabel="Document views"
                  items={[
                    { value: 'recent', label: 'Recent', icon: 'clock' },
                    { value: 'favorites', label: 'Starred', icon: 'star' },
                    { value: 'shared', label: 'Shared with Me', icon: 'users' },
                    { value: 'trash', label: 'Trash', icon: 'trash' },
                  ]}
                />

                {loading ? (
                  <LoadingStatus>Loading documents…</LoadingStatus>
                ) : loadError ? (
                  <Alert tone="danger">
                    <div className="fl-between">
                      {loadError}
                      <Button size="sm" icon="refresh" onClick={loadList}>Retry</Button>
                    </div>
                  </Alert>
                ) : docs.length === 0 ? (
                  <EmptyState
                    icon={tab === 'trash' ? 'trash' : 'file'}
                    title={tab === 'trash' ? 'Trash is empty' : 'No documents here yet'}
                    description={tab === 'recent' ? (templates.length ? 'Create your first document or pick a template above.' : 'Choose New Doc to start writing in your private space.') : undefined}
                    action={tab !== 'trash' ? <Button variant="primary" icon="plus" disabled={!defaultSpaceId} actionKey={createKey} onClick={() => handleQuickCreate()}>New Document</Button> : undefined}
                  />
                ) : (
                  <div className="fl-table-wrap">
                    <table className="fl-table">
                      <thead>
                        <tr>
                          <th>Document</th>
                          <th>Space</th>
                          <th>Owner</th>
                          <th>Updated</th>
                          <th className="fl-table__actions" style={{ width: 120 }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {docs.map(doc => (
                          <tr key={doc.id}>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Icon name="file" size={15} />
                                <div>
                                  {tab === 'trash' ? (
                                    <div style={{ fontWeight: 560 }}>{doc.title}</div>
                                  ) : (
                                    <Link to={`/docs/${doc.id}`} style={{ fontWeight: 560, color: 'var(--fl-text)' }}>
                                      {doc.title}
                                    </Link>
                                  )}
                                  {doc.excerpt && (
                                    <div className="fl-faint" style={{ fontSize: '0.76rem', maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {doc.excerpt}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td>
                              <Link to={`/spaces/${doc.spaceId}`} style={{ textDecoration: 'none' }}>
                                <Badge tone={doc.spaceKind === 'personal' ? 'neutral' : 'accent'}>{doc.spaceName}</Badge>
                              </Link>
                            </td>
                            <td className="fl-small">{doc.ownerName}</td>
                            <td className="fl-small fl-muted">{formatRelativeTime(doc.updatedAt)}</td>
                            <td className="fl-table__actions">
                              {tab === 'trash' ? (
                                <div style={{ display: 'inline-flex', gap: 4 }}>
                                  <Button
                                    size="sm"
                                    actionKey={`trash:${doc.id}`}
                                    onClick={async () => {
                                      try {
                                        await api(`${docPath(doc.id)}/restore`, { method: 'POST' })
                                        notify.success('Document restored')
                                        await Promise.all([currentList.current?.(), refreshTree(doc.spaceId)])
                                      } catch (err) {
                                        notify.error(err instanceof Error ? err.message : 'Restore failed')
                                      }
                                    }}
                                  >
                                    Restore
                                  </Button>
                                  <IconButton
                                    icon="trash"
                                    label="Delete permanently"
                                    size="sm"
                                    variant="danger"
                                    actionKey={`trash:${doc.id}`}
                                    onClick={async () => {
                                      const ok = await confirm({
                                        title: 'Delete permanently',
                                        message: `Permanently delete "${doc.title}" and all its version history? This cannot be undone.`,
                                        confirmLabel: 'Delete permanently',
                                        tone: 'danger',
                                      })
                                      if (!ok) return
                                      try {
                                        await api(`${docPath(doc.id)}?purge=1`, { method: 'DELETE' })
                                        notify.success('Permanently deleted')
                                        await Promise.all([currentList.current?.(), refreshTree(doc.spaceId)])
                                      } catch (err) {
                                        notify.error(err instanceof Error ? err.message : 'Delete failed')
                                      }
                                    }}
                                  />
                                </div>
                              ) : (
                                <IconButton
                                  icon="star"
                                  actionKey={favoriteKey(doc.id)}
                                  label={doc.isFavorite ? 'Unstar' : 'Star'}
                                  size="sm"
                                  style={doc.isFavorite ? { color: 'var(--fl-warning)' } : undefined}
                                  onClick={async () => {
                                    try {
                                      await api(`${FAVORITES_PATH}/doc/${doc.id}`, { method: doc.isFavorite ? 'DELETE' : 'PUT' })
                                      await currentList.current?.()
                                    } catch (err) {
                                      notify.error(err instanceof Error ? err.message : 'Could not update star')
                                    }
                                  }}
                                />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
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
