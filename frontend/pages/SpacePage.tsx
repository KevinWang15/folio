import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { docPage } from '#shared/pages.ts'
import { spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { useResource } from '../lib/useResource.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { Badge, Button, confirm, EmptyState, Field, Icon, MenuButton } from '../ui/index.ts'
import { FormDialog } from '../workspace/FormDialog.tsx'
import { Loaded } from '../workspace/Sections.tsx'
import { usePageImport } from '../workspace/usePageImport.ts'
import { NewPageButton } from '../workspace/NewPageButton.tsx'
import { Topbar } from '../workspace/AppFrame.tsx'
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
            <Link to={docPage(node.id)} className="fl-menu__item" style={{ '--depth': Math.min(depth, 5) } as CSSProperties}>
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
  const { loadTree, treesBySpace, treeErrors, spaces, refreshSpaces } = useWorkspace()
  // Answers belong to the space they were asked for: moving to another space never shows the previous one.
  const loaded = useResource<SpaceSummary>(spacePath(id), { timeout: 15_000, failure: msg('Could not load this space.') })
  const space = loaded.data ?? null
  const tree = treesBySpace[id]
  const error = loaded.error ?? (treeErrors[id] ? msg('Could not load this space.') : undefined)
  const [editing, setEditing] = useState(false)

  useEffect(() => { void loadTree(id).catch(() => undefined) }, [id, loadTree])
  const retry = () => {
    loaded.reload()
    void loadTree(id).catch(() => undefined)
  }

  const spaceTitle = space ? space.name : msg('Space')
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

  return (
    <>
      <Topbar title={<span className="fl-topbar__title">{spaceTitle}</span>} actions={
        space?.canCreateDoc ? <NewPageButton space={space} importing={importing} /> : null
      } />
      {importing.ui}
      <div className="fl-page" {...importing.bind(space ?? undefined)}>
        <div className="fl-page__inner" {...(space ? pageDataContext(msg('Space: {name}', { name: space.name }), spaceContextKey) : {})}>
          <Loaded error={error} loading={!space || !tree} retry={retry} label={msg('Loading space…')}>{() => space && tree && (
            <>
              <div className="fl-card fl-space-head">
                <div className="fl-space-head__main">
                  <div className="fl-space-head__title">
                    <Icon name={space.kind === 'personal' ? 'folder' : 'book'} size={22} />
                    <h1>{space.name}</h1>
                    <Badge tone="accent">{space.orgPath.join(' / ')}</Badge>
                  </div>
                  {space.description && <p className="fl-muted">{space.description}</p>}
                  <div className="fl-faint fl-small">
                    {msg('{count, plural, one {# document} other {# documents}}', { count: docCount })}
                    {space.canCreateDoc && ' · ' + msg('Drop Markdown or text files here to import')}
                  </div>
                </div>
                {space.canWrite && space.kind === 'wiki' && (
                  <MenuButton label={msg('Actions for {name}', { name: space.name })} actionKey={'space:' + space.id} entries={[
                    { kind: 'item', id: 'edit', icon: 'edit', label: msg('Edit space'), onSelect: () => setEditing(true) },
                    { kind: 'sep', id: 'sep' },
                    { kind: 'item', id: 'delete', icon: 'trash', label: msg('Delete space'), danger: true, onSelect: async () => {
                      const ok = await confirm({
                        title: msg('Delete space'),
                        message: msg('Delete “{name}” and {count, plural, one {its # document} other {all # documents}}? This action cannot be undone.', { name: space.name, count: docCount }),
                        confirmLabel: msg('Delete space'),
                        tone: 'danger',
                      })
                      if (!ok) return
                      await api(spacePath(space.id), { method: 'DELETE' })
                      await refreshSpaces()
                      notify.success(msg('Space deleted'))
                      navigate('/')
                    } },
                  ]} />
                )}
              </div>

              <div className="fl-card fl-space-pages">
                {tree.length === 0 ? (
                  <EmptyState
                    icon="file"
                    title={msg('No pages in this space yet')}
                    action={space.canCreateDoc ? <Button variant="primary" icon="plus" actionKey={newPageKey(space.id)} onClick={() => create({ spaceId: space.id })}>{msg('Create first page')}</Button> : undefined}
                  />
                ) : (
                  <FlatTreeList nodes={tree} />
                )}
              </div>
            </>
          )}</Loaded>
        </div>
      </div>

      {editing && space && <EditSpaceDialog space={space} onClose={() => setEditing(false)} onSaved={async () => {
        setEditing(false)
        loaded.reload()
        await refreshSpaces()
        notify.success(msg('Space updated'))
      }} />}
    </>
  )
}

function EditSpaceDialog({ space, onClose, onSaved }: { space: SpaceSummary; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(space.name)
  const [description, setDescription] = useState(space.description)
  return (
    <FormDialog title={msg('Edit space')} submitLabel={msg('Save changes')} disabled={!name.trim()} onClose={onClose} submit={async () => {
      await api(spacePath(space.id), { method: 'PATCH', body: { name: name.trim(), description: description.trim() } })
      await onSaved()
    }}>
      <Field label={msg('Space name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label={msg('Description')}>
        <textarea className="fl-textarea" value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
    </FormDialog>
  )
}
