import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { DOCS_PATH, docPath } from '#shared/documents.ts'
import type { DriveDocument, DriveQuery, DriveResult, DriveView, HomeCounts } from '#shared/drive.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { cx, formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Avatar, Alert, Button, confirm, EmptyState, Icon, IconButton, LoadingStatus, Tabs } from '../ui/index.ts'
import { useDocumentContextMenu } from '../workspace/documentMenuContext.ts'
import { DocumentMenuButton, FavoriteButton } from '../workspace/DocumentMenu.tsx'
import { documentChanged } from '../workspace/documentActions.ts'
import { driveViews } from '../workspace/driveViews.ts'
import { useDriveData } from './useDriveData.ts'
import { DrivePager, DriveSearch } from './DriveControls.tsx'

const homeTabs = ['recent', 'owned', 'shared', 'favorites'] as const satisfies readonly (keyof HomeCounts)[]
const labelFor = (key: DriveView | 'owned') => key === 'owned' ? 'Owned by me' : driveViews[key].label

const empty = {
  owned: ['No documents of your own yet', 'Documents you create in any space will appear here.'],
  recent: ['No recent documents', 'Create a page or open one in a space to get started.'],
  favorites: ['No favorites yet', 'Star a document to keep it here.'],
  shared: ['No shared documents', 'Documents shared with you or your groups will appear here.'],
  trash: ['Trash is empty', 'Deleted documents appear here so you can restore them later.'],
}
const activity = { recent: 'Visited / updated', favorites: 'Favorited', shared: 'Updated', trash: 'Deleted' }
const sources = { personal: 'My space', workspace: 'Workspace', direct: 'Direct', parent: 'Parent page', public: 'Public' }

function DriveActions({ doc, trash }: { doc: DriveDocument; trash: boolean }) {
  const { id, title, capabilities } = doc
  if (trash) return (
    <div className="fl-drive-row-actions">
      <Button size="sm" actionKey={'trash:' + id} disabled={doc.needsParentRestore || !capabilities.canRead}
        title={doc.needsParentRestore ? 'Restore the parent page first' : !capabilities.canRead ? 'Read access required' : 'Restore document'}
        onClick={async () => {
          await api(docPath(id) + '/restore', { method: 'POST' })
          notify.success('Document restored')
          await documentChanged({ type: 'restored', id, spaceId: doc.spaceId })
        }}>Restore</Button>
      <IconButton icon="trash" size="sm" label="Delete permanently" actionKey={'trash:' + id} variant="danger"
        onClick={async () => {
          if (!await confirm({ title: 'Delete permanently?', tone: 'danger', confirmLabel: 'Delete permanently',
            message: `“${title}” and its attachments will be deleted forever. This can’t be undone.` })) return
          await api(docPath(id) + '?purge=1', { method: 'DELETE' })
          notify.success('Document permanently deleted')
          documentChanged()
        }} />
    </div>
  )

  return <div className="fl-drive-row-actions">
    <FavoriteButton doc={doc} />
    <DocumentMenuButton doc={doc} />
  </div>
}

function DocumentRow({ doc, view, updated }: { doc: DriveDocument; view: DriveView; updated: boolean }) {
  const contextMenu = useDocumentContextMenu()
  const trash = view === 'trash'
  const date = (updated ? null : trash ? doc.trashedAt : view === 'favorites' ? doc.favoritedAt
    : view === 'recent' ? doc.lastViewedAt : null) ?? doc.updatedAt
  const { canManageAccess, canWrite, canComment, canReview, canSuggest } = doc.capabilities
  const access = canManageAccess ? 'Can manage' : canWrite ? 'Can edit' : canComment ? 'Can comment'
    : canSuggest ? 'Can suggest' : canReview ? 'Can review' : 'Can view'
  const location = [doc.spaceName, doc.parentTitle].filter(Boolean).join(' / ')
  const name = <><Icon name={doc.docType === 'folder' ? 'folder' : 'file'} size={17} /><span>{doc.title}</span></>
  return (
    <tr onContextMenu={e => {
      if (!trash && !(e.target as HTMLElement).closest('a, button')) contextMenu(e, doc)
    }}>
      <td className="fl-drive-name">
        {trash ? <strong title={doc.title}>{name}</strong> : <Link to={'/docs/' + doc.id} title={doc.title}>{name}</Link>}
        {doc.excerpt && <div className="fl-drive-excerpt">{doc.excerpt}</div>}
        {doc.needsParentRestore && <small>Restore the parent page first</small>}
      </td>
      <td className="fl-drive-location"><div title={location}><Icon name="folder" size={14} /><span>{location}</span></div></td>
      <td className="fl-drive-owner"><div title={doc.ownerName}><Avatar name={doc.ownerName} size={22} /><span>{doc.ownerName}</span></div></td>
      {!trash && <td className="fl-drive-access">{sources[doc.accessSource]} · {access}</td>}
      <td className="fl-drive-date"><time dateTime={date} title={new Date(date).toLocaleString()}>{formatRelativeTime(date)}</time></td>
      <td className="fl-drive-actions"><DriveActions doc={doc} trash={trash} /></td>
    </tr>
  )
}

export function DocumentList({ view: route }: { view: DriveView | 'home' }) {
  const { canGlobal } = useSession()
  const [params, setParams] = useSearchParams()
  const tabs = homeTabs.filter(key => key !== 'favorites' || canGlobal('favorite.read'))
  const tab = tabs.find(key => key === params.get('tab')) ?? 'recent'
  const selected = route === 'home' ? tab : route
  const view = selected === 'owned' ? 'recent' : selected
  const top = useRef<HTMLElement>(null)
  const [search, setSearch] = useState('')
  const [owner, setOwner] = useState<NonNullable<DriveQuery['owner']>>('all')
  const [sort, setSort] = useState<NonNullable<DriveQuery['sort']>>('activity')
  const [page, setPage] = useState(0)
  const [grid, setGrid] = useState(() => {
    try { return localStorage.getItem('folio.driveLayout') === 'grid' } catch { return false }
  })
  const limit = 30
  const query = new URLSearchParams({
    view, owner: selected === 'owned' ? 'mine' : owner, sort,
    q: search.trim(), limit: String(limit), offset: String(page * limit),
  })
  if (route === 'home') query.set('counts', 'home')
  const { data, error, retry } = useDriveData<DriveResult>(DOCS_PATH + '?' + query, !!search.trim())
  const docsKey = pageKey('home-docs', selected)
  usePageData(docsKey, () => ({
    view: selected, documents: data?.documents.map(({ id, title, spaceName, ownerName, wordCount, updatedAt }) =>
      ({ id, title, spaceName, ownerName, wordCount, updatedAt })),
  }))
  const filtered = !!search.trim() || owner !== 'all' || page > 0
  const trash = view === 'trash'
  return (
    <section className="fl-drive-list" ref={top} {...pageDataContext(labelFor(selected), docsKey)}>
      {route === 'home' && (
        <Tabs className="fl-home-tabs" ariaLabel="Home documents" value={tab}
          items={tabs.map(value => ({ value, label: labelFor(value), count: data?.homeCounts?.[value] ?? null }))}
          onChange={next => {
            if (next === tab) return
            const url = new URLSearchParams(params)
            if (next === 'recent') url.delete('tab')
            else url.set('tab', next)
            setPage(0)
            setParams(url, { replace: true })
          }} />
      )}
      <div className="fl-drive-tools">
        <DriveSearch value={search} onChange={next => { setPage(0); setSearch(next) }} placeholder="Search by title, owner or location" />
        <div className="fl-drive-filters">
          {route !== 'home' && view !== 'shared' && <select className="fl-select" aria-label="Filter by owner" value={owner}
            onChange={e => { setPage(0); setOwner(e.target.value as typeof owner) }}>
            <option value="all">All owners</option><option value="mine">Owned by me</option><option value="others">Others</option>
          </select>}
          <select className="fl-select" aria-label="Sort documents" value={view === 'shared' && sort === 'updated' ? 'activity' : sort}
            onChange={e => { setPage(0); setSort(e.target.value as typeof sort) }}>
            <option value="activity">{trash ? 'Recently deleted' : view === 'favorites' ? 'Recently added' : view === 'shared' ? 'Last updated' : 'Last activity'}</option>
            {view !== 'shared' && <option value="updated">Last updated</option>}
            <option value="oldest">Oldest first</option><option value="title">Title A–Z</option>
          </select>
          <div role="group" aria-label="Layout" className="fl-drive-layout">
            {(['list', 'grid'] as const).map(layout => <IconButton key={layout} icon={layout} size="sm"
              label={layout === 'grid' ? 'Grid view' : 'List view'} aria-pressed={grid === (layout === 'grid')} onClick={() => {
                setGrid(layout === 'grid')
                try { localStorage.setItem('folio.driveLayout', layout) } catch { /* Storage may be disabled. */ }
              }} />)}
          </div>
        </div>
      </div>
      {error ? <Alert tone="danger">{error} <Button size="sm" onClick={retry}>Retry</Button></Alert> : (!data ? <LoadingStatus>Loading documents…</LoadingStatus>
        : !data.documents.length ? filtered ? <EmptyState icon="search" title="No matching documents"
          action={<Button onClick={() => { setPage(0); setSearch(''); setOwner('all') }}>Reset filters</Button>} />
          : <EmptyState icon={driveViews[view].icon} title={empty[selected][0]} description={empty[selected][1]} />
          : <table aria-label={labelFor(selected)} className={cx('fl-drive-table', grid && 'is-grid', trash && 'is-trash')}>
            <thead><tr>
              <th>Name</th><th>Location</th><th>Owner</th>{!trash && <th>Your access</th>}
              <th>{sort === 'updated' ? 'Updated' : activity[view]}</th><th>Actions</th>
            </tr></thead>
            <tbody>{data.documents.map(doc => <DocumentRow key={doc.id} doc={doc} view={view} updated={sort === 'updated'} />)}</tbody>
          </table>)}
      {data && <DrivePager page={page} hasMore={data.hasMore} onChange={next => {
        setPage(next)
        top.current?.scrollIntoView({ block: 'start' })
      }} />}
    </section>
  )
}
