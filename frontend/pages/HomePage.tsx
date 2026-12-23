import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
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
import { api } from '../api.ts'
import { FOLIO_ASSISTANT_ID, openAssistant } from '../assistant/owner.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Badge, Button, EmptyState, Field, Icon, IconButton, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

type HomeTab = 'recent' | 'favorites' | 'shared' | 'trash'

export function HomePage() {
  const { session, canAnyOrg } = useSession()
  const { spaces, createDoc, refreshSpaces, setSearchOpen } = useWorkspace()
  const navigate = useNavigate()

  const [tab, setTab] = useState<HomeTab>('recent')
  const [docs, setDocs] = useState<DocumentSummary[]>([])
  const [templates, setTemplates] = useState<DocumentTemplateView[]>([])
  const [loading, setLoading] = useState(true)

  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [orgs, setOrgs] = useState<OrgTreeView | null>(null)
  const [spaceName, setSpaceName] = useState('')
  const [spaceDesc, setSpaceDesc] = useState('')
  const [spaceOrgId, setSpaceOrgId] = useState('')
  const importInputRef = useRef<HTMLInputElement>(null)

  const loadList = useCallback(async () => {
    if (!session?.user) {
      setDocs([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const [docsRes, tplRes] = await Promise.all([
        api<{ documents: DocumentSummary[] }>(`${DOCS_PATH}?view=${tab}`),
        api<{ templates: DocumentTemplateView[] }>(TEMPLATES_PATH),
      ])
      setDocs(docsRes.documents)
      setTemplates(tplRes.templates)
    } catch {
      setDocs([])
    } finally {
      setLoading(false)
    }
  }, [session?.user, tab])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadList() })
    return () => { active = false }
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

  const handleQuickCreate = async (templateId?: string) => {
    if (!defaultSpaceId) {
      toast.error('No writable space available')
      return
    }
    try {
      const created = await createDoc({ spaceId: defaultSpaceId, templateId })
      navigate(`/docs/${created.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create document')
    }
  }

  const handleImportMarkdown = async (file: File) => {
    if (!defaultSpaceId) return
    const text = await file.text()
    const title = file.name.replace(/\.(md|markdown|txt)$/i, '') || 'Imported Document'
    try {
      const created = await createDoc({ spaceId: defaultSpaceId, title, markdown: text })
      toast.success(`Imported "${title}"`)
      navigate(`/docs/${created.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    }
  }

  const openCreateSpace = async () => {
    setNewSpaceOpen(true)
    const tree = await api<OrgTreeView>(ORG_PATH).catch(() => null)
    setOrgs(tree)
    if (tree && !spaceOrgId) setSpaceOrgId(tree.rootId)
  }

  const submitNewSpace = async () => {
    if (!spaceName.trim() || !spaceOrgId) return
    try {
      const sp = await api<{ id: string }>(SPACES_PATH, {
        method: 'POST',
        body: { name: spaceName.trim(), description: spaceDesc.trim(), orgNodeId: spaceOrgId },
      })
      setNewSpaceOpen(false)
      setSpaceName('')
      setSpaceDesc('')
      await refreshSpaces()
      toast.success('Created Wiki space')
      navigate(`/spaces/${sp.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create space')
    }
  }

  return (
    <AppFrame
      topbarLeft={<strong style={{ fontSize: '0.94rem' }}>Home &amp; Drive</strong>}
      topbarRight={
        session?.user ? (
          <>
            <Button size="sm" icon="upload" onClick={() => importInputRef.current?.click()}>Import .md</Button>
            {canAnyOrg('space.create') && (
              <Button size="sm" icon="book" onClick={() => void openCreateSpace()}>New Space</Button>
            )}
            <Button size="sm" variant="primary" icon="plus" onClick={() => void handleQuickCreate()}>New Doc</Button>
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
          if (f) void handleImportMarkdown(f)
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
              <Button icon="search" onClick={() => setSearchOpen(true)}>Search workspace (⌘K)</Button>
              <Button variant="primary" icon="sparkles" onClick={() => openAssistant(FOLIO_ASSISTANT_ID)}>Ask AI</Button>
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
                      <div
                        key={tpl.id}
                        className="fl-card fl-card--interactive"
                        onClick={() => void handleQuickCreate(tpl.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <Icon name="template" size={17} style={{ color: 'var(--fl-accent)' }} />
                          <Badge>{tpl.category}</Badge>
                        </div>
                        <div style={{ fontWeight: 620, fontSize: '0.9rem' }}>{tpl.title}</div>
                        <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{tpl.description}</p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Documents Drive Table */}
              <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }} {...pageDataContext(`Home documents (${tab})`, docsKey)}>
                <div className="fl-tabs">
                  {([
                    ['recent', 'Recent', 'clock'],
                    ['favorites', 'Starred', 'star'],
                    ['shared', 'Shared with Me', 'users'],
                    ['trash', 'Trash', 'trash'],
                  ] as const).map(([id, label, icon]) => (
                    <button
                      key={id}
                      type="button"
                      className="fl-tabs__btn"
                      aria-selected={tab === id}
                      onClick={() => setTab(id)}
                    >
                      <Icon name={icon} size={14} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {loading ? (
                  <div style={{ padding: 32, textAlign: 'center' }}><span className="fl-spinner fl-spinner--lg" /></div>
                ) : docs.length === 0 ? (
                  <EmptyState
                    icon={tab === 'trash' ? 'trash' : 'file'}
                    title={tab === 'trash' ? 'Trash is empty' : 'No documents here yet'}
                    description={tab === 'recent' ? 'Create your first document or pick a template above.' : undefined}
                    action={tab !== 'trash' ? <Button variant="primary" icon="plus" onClick={() => void handleQuickCreate()}>New Document</Button> : undefined}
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
                          <th style={{ width: 120 }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {docs.map(doc => (
                          <tr
                            key={doc.id}
                            style={{ cursor: tab === 'trash' ? 'default' : 'pointer' }}
                            onClick={() => { if (tab !== 'trash') navigate(`/docs/${doc.id}`) }}
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Icon name="file" size={15} />
                                <div>
                                  <div style={{ fontWeight: 560 }}>{doc.title}</div>
                                  {doc.excerpt && <div className="fl-faint" style={{ fontSize: '0.76rem', maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.excerpt}</div>}
                                </div>
                              </div>
                            </td>
                            <td><Badge tone={doc.spaceKind === 'personal' ? 'neutral' : 'accent'}>{doc.spaceName}</Badge></td>
                            <td className="fl-small">{doc.ownerName}</td>
                            <td className="fl-small fl-muted">{formatRelativeTime(doc.updatedAt)}</td>
                            <td onClick={e => e.stopPropagation()}>
                              {tab === 'trash' ? (
                                <div style={{ display: 'flex', gap: 4 }}>
                                  <Button
                                    size="sm"
                                    onClick={async () => {
                                      await api(`${docPath(doc.id)}/restore`, { method: 'POST' })
                                      toast.success('Document restored')
                                      await loadList()
                                    }}
                                  >
                                    Restore
                                  </Button>
                                  <IconButton
                                    icon="trash"
                                    label="Delete permanently"
                                    size="sm"
                                    variant="danger"
                                    onClick={async () => {
                                      await api(`${docPath(doc.id)}?purge=1`, { method: 'DELETE' })
                                      toast.success('Permanently deleted')
                                      await loadList()
                                    }}
                                  />
                                </div>
                              ) : (
                                <IconButton
                                  icon="star"
                                  label={doc.isFavorite ? 'Unstar' : 'Star'}
                                  size="sm"
                                  style={doc.isFavorite ? { color: 'var(--fl-warning)' } : undefined}
                                  onClick={async () => {
                                    await api(`${FAVORITES_PATH}/doc/${doc.id}`, { method: doc.isFavorite ? 'DELETE' : 'PUT' })
                                    await loadList()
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
            <Button variant="primary" disabled={!spaceName.trim() || !spaceOrgId} onClick={() => void submitNewSpace()}>
              Create Space
            </Button>
          </>
        }
      >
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
