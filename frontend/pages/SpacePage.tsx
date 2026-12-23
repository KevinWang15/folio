import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { Badge, Button, EmptyState, Icon } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

function FlatTreeList({ nodes, depth = 0, onOpen }: { nodes: readonly DocumentTreeNode[]; depth?: number; onOpen: (id: string) => void }) {
  return (
    <>
      {nodes.map(node => (
        <div key={node.id}>
          <button
            type="button"
            className="fl-menu__item"
            style={{ paddingLeft: 12 + depth * 20, justifyContent: 'space-between' }}
            onClick={() => onOpen(node.id)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Icon name={node.docType === 'folder' ? 'folder' : 'file'} size={15} />
              <strong>{node.title}</strong>
              {node.isPinned && <Badge tone="accent">Pinned</Badge>}
            </span>
            <span className="fl-faint fl-small">{formatRelativeTime(node.updatedAt)}</span>
          </button>
          {node.children.length > 0 && <FlatTreeList nodes={node.children} depth={depth + 1} onOpen={onOpen} />}
        </div>
      ))}
    </>
  )
}

export function SpacePage() {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { loadTree, createDoc, refreshSpaces } = useWorkspace()
  const [space, setSpace] = useState<SpaceSummary | null>(null)
  const [tree, setTree] = useState<DocumentTreeNode[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [sp, t] = await Promise.all([api<SpaceSummary>(spacePath(id)), loadTree(id)])
      setSpace(sp)
      setTree(t)
    } catch {
      setSpace(null)
    } finally {
      setLoading(false)
    }
  }, [id, loadTree])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => { active = false }
  }, [load])

  const spaceContextKey = pageKey('space', id)
  usePageData(
    spaceContextKey,
    useCallback(
      () => (space ? { id: space.id, name: space.name, description: space.description, kind: space.kind, tree } : null),
      [space, tree],
    ),
  )

  const handleNewDoc = async () => {
    if (!space) return
    const created = await createDoc({ spaceId: space.id, title: 'Untitled' })
    navigate(`/docs/${created.id}`)
  }

  return (
    <AppFrame
      topbarLeft={<strong>{space?.name ?? 'Space'}</strong>}
      topbarRight={
        space?.canCreateDoc ? (
          <Button size="sm" variant="primary" icon="plus" onClick={() => void handleNewDoc()}>
            New Page
          </Button>
        ) : null
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner" {...(space ? pageDataContext(`Space: ${space.name}`, spaceContextKey) : {})}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><span className="fl-spinner fl-spinner--lg" /></div>
          ) : !space ? (
            <EmptyState icon="alert" title="Space not found or access denied" />
          ) : (
            <>
              <div className="fl-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Icon name={space.kind === 'personal' ? 'folder' : 'book'} size={22} style={{ color: 'var(--fl-accent)' }} />
                    <h1 style={{ fontSize: '1.5rem' }}>{space.name}</h1>
                    <Badge tone="accent">{space.orgPath.join(' / ')}</Badge>
                  </div>
                  {space.description && <p className="fl-muted" style={{ marginTop: 6 }}>{space.description}</p>}
                  <div className="fl-faint fl-small" style={{ marginTop: 8 }}>{space.docCount} documents</div>
                </div>
                {space.canWrite && space.kind === 'wiki' && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon="trash"
                    onClick={async () => {
                      if (!confirm(`Delete space "${space.name}" and all its documents?`)) return
                      await api(spacePath(space.id), { method: 'DELETE' })
                      await refreshSpaces()
                      toast.success('Space deleted')
                      navigate('/')
                    }}
                  >
                    Delete Space
                  </Button>
                )}
              </div>

              <div className="fl-card" style={{ padding: 10 }}>
                {tree.length === 0 ? (
                  <EmptyState
                    icon="file"
                    title="No pages in this space yet"
                    action={space.canCreateDoc ? <Button variant="primary" icon="plus" onClick={() => void handleNewDoc()}>Create First Page</Button> : undefined}
                  />
                ) : (
                  <FlatTreeList nodes={tree} onOpen={docId => navigate(`/docs/${docId}`)} />
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </AppFrame>
  )
}
