import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { notify } from '../lib/notify.ts'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { api, ApiError } from '../api.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { Alert, LoadingStatus, Badge, Button, confirm, EmptyState, Field, Icon, Modal } from '../ui/index.ts'
import { usePageImport } from '../workspace/usePageImport.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { DocumentMenuButton } from '../workspace/DocumentMenu.tsx'
import { useDocumentContextMenu } from '../workspace/documentMenuContext.ts'
import { useCreatePage } from '../workspace/documentCommands.ts'
import { newPageKey } from '../workspace/documentActions.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

function FlatTreeList({ nodes, depth = 0 }: { nodes: readonly DocumentTreeNode[]; depth?: number }) {
  const contextMenu = useDocumentContextMenu()
  return (
    <>
      {nodes.map(node => (
        <div key={node.id}>
          <div className="fl-space-page-row" onContextMenu={e => contextMenu(e, node)}>
            <Link to={`/docs/${node.id}`} className="fl-menu__item" style={{ paddingLeft: 12 + Math.min(depth, 5) * 16 }}>
              <Icon name={node.docType === 'folder' ? 'folder' : 'file'} size={15} />
              <strong title={node.title}>{node.title}</strong>
              {node.isPinned && <Badge tone="accent">{msg('Pinned')}</Badge>}
              <span className="fl-faint fl-small fl-hide-mobile">{formatRelativeTime(node.updatedAt)}</span>
            </Link>
            <DocumentMenuButton doc={node} />
          </div>
          {node.children.length > 0 && <FlatTreeList nodes={node.children} depth={depth + 1} />}
        </div>
      ))}
    </>
  )
}

export function SpacePage() {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const importing = usePageImport()
  const { create } = useCreatePage()
  const { loadTree, treesBySpace, spaces, refreshSpaces } = useWorkspace()
  const [space, setSpace] = useState<SpaceSummary | null>(null)
  const tree = treesBySpace[id]
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [editOpen, setEditOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const loadAbortRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    loadAbortRef.current?.abort()
    const abort = new AbortController()
    loadAbortRef.current = abort
    setLoading(true)
    setError(null)
    try {
      const [sp] = await Promise.all([api<SpaceSummary>(spacePath(id), { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]) }), loadTree(id)])
      if (abort.signal.aborted) return
      setSpace(sp)
    } catch (err) {
      if (!abort.signal.aborted) {
        setSpace(null)
        setError(err instanceof ApiError ? err.message : msg('Could not load this space.'))
      }
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }, [id, loadTree])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => {
      active = false
      loadAbortRef.current?.abort()
    }
  }, [load])

  const spaceTitle = space?.id === id ? space.name : msg('Space')
  const docCount = spaces.find(s => s.id === id)?.docCount ?? space?.docCount ?? 0
  usePageTitle(spaceTitle)

  const spaceContextKey = pageKey('space', id)
  usePageData(
    spaceContextKey,
    useCallback(
      () => (space ? { id: space.id, name: space.name, description: space.description, kind: space.kind, tree } : null),
      [space, tree],
    ),
  )

  const submitEdit = async () => {
    if (!space || !editName.trim()) return
    setSaving(true)
    setEditError(null)
    try {
      await api(spacePath(space.id), {
        method: 'PATCH',
        body: { name: editName.trim(), description: editDesc.trim() },
      })
      setEditOpen(false)
      await Promise.all([load(), refreshSpaces()])
      notify.success(msg('Space updated'))
    } catch (err) {
      setEditError(err instanceof Error ? err.message : msg('Failed to update space'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <AppFrame
      topbarLeft={<span className="fl-topbar__title">{spaceTitle}</span>}
      topbarRight={
        space?.canCreateDoc ? (
          <Button size="sm" variant="primary" icon="plus" actionKey={newPageKey(space.id)} onClick={() => create({ spaceId: space.id })}>
            {msg('New page')}</Button>
        ) : null
      }
    >
      {importing.ui}
      <div className="fl-page" {...importing.bind(!loading && space?.id === id ? space : undefined)}>
        <div className="fl-page__inner" {...(space ? pageDataContext(`Space: ${space.name}`, spaceContextKey) : {})}>
          {loading ? (
            <LoadingStatus>{msg('Loading space…')}</LoadingStatus>
          ) : !space || !tree ? (
            <EmptyState icon="alert" title={error ?? msg('Space not found or access denied')} action={<Button icon="refresh" onClick={load}>{msg('Retry')}</Button>} />
          ) : (
            <>
              <div className="fl-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Icon name={space.kind === 'personal' ? 'folder' : 'book'} size={22} style={{ color: 'var(--fl-accent)' }} />
                    <h1 style={{ fontSize: '1.5rem' }}>{space.name}</h1>
                    <Badge tone="accent">{space.orgPath.join(' / ')}</Badge>
                  </div>
                  {space.description && <p className="fl-muted" style={{ marginTop: 6 }}>{space.description}</p>}
                  <div className="fl-faint fl-small" style={{ marginTop: 8 }}>
                    {msg('{count, plural, one {# document} other {# documents}}', { count: docCount })}
                    {space.canCreateDoc && ' · ' + msg('Drop Markdown or text files here to import')}
                  </div>
                </div>
                {space.canWrite && space.kind === 'wiki' && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button
                      size="sm"
                      icon="edit"
                      onClick={() => {
                        setEditName(space.name)
                        setEditDesc(space.description)
                        setEditError(null)
                        setEditOpen(true)
                      }}
                    >
                      {msg('Edit Space')}</Button>
                    <Button
                      size="sm"
                      variant="danger"
                      icon="trash"
                      onClick={async () => {
                        const ok = await confirm({
                          title: msg('Delete space'),
                          message: msg('Delete “{name}” and {count, plural, one {its # document} other {all # documents}}? This action cannot be undone.', { name: space.name, count: docCount }),
                          confirmLabel: msg('Delete Space'),
                          tone: 'danger',
                        })
                        if (!ok) return
                        try {
                          await api(spacePath(space.id), { method: 'DELETE' })
                          await refreshSpaces()
                          notify.success(msg('Space deleted'))
                          navigate('/')
                        } catch (err) {
                          notify.error(err instanceof Error ? err.message : msg('Could not delete space'))
                        }
                      }}
                    >
                      {msg('Delete Space')}</Button>
                  </div>
                )}
              </div>

              <div className="fl-card" style={{ padding: 10 }}>
                {tree.length === 0 ? (
                  <EmptyState
                    icon="file"
                    title={msg('No pages in this space yet')}
                    action={space.canCreateDoc ? <Button variant="primary" icon="plus" actionKey={newPageKey(space.id)} onClick={() => create({ spaceId: space.id })}>{msg('Create First Page')}</Button> : undefined}
                  />
                ) : (
                  <FlatTreeList nodes={tree} />
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={msg('Edit Knowledge Space')}
        footer={
          <>
            <Button onClick={() => setEditOpen(false)}>{msg('Cancel')}</Button>
            <Button variant="primary" busy={saving} disabled={!editName.trim()} onClick={() => submitEdit()}>
              {msg('Save Changes')}</Button>
          </>
        }
      >
        {editError && <Alert tone="danger">{editError}</Alert>}
        <Field label={msg('Space name')}>
          <input className="fl-input" value={editName} onChange={e => setEditName(e.target.value)} autoFocus />
        </Field>
        <Field label={msg('Description')}>
          <textarea className="fl-textarea" value={editDesc} onChange={e => setEditDesc(e.target.value)} />
        </Field>
      </Modal>
    </AppFrame>
  )
}
