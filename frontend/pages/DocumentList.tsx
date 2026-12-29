import { getLocale, msg } from '../i18n/messages.ts'
import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { DOCS_PATH, docPath } from '#shared/documents.ts'
import type { DriveDocument, DriveQuery, DriveResult, DriveView, HomeCounts } from '#shared/drive.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { cx, formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Avatar, Alert, Button, confirm, EmptyState, Icon, IconButton, LoadingStatus, SearchField, Tabs } from '../ui/index.ts'
import { useDocumentContextMenu } from '../workspace/documentMenuContext.ts'
import { DocumentMenuButton, FavoriteButton } from '../workspace/DocumentMenu.tsx'
import { documentChanged } from '../workspace/documentActions.ts'
import { driveViews } from '../workspace/driveViews.ts'
import { useDriveData } from './useDriveData.ts'
import { DrivePager } from './DriveControls.tsx'

const homeTabs = ['recent', 'owned', 'shared', 'favorites'] as const satisfies readonly (keyof HomeCounts)[]
const labelFor = (key: DriveView | 'owned') => key === 'owned' ? msg('Owned by me') : driveViews[key].label

const empty = {
  get owned() { return [msg('No documents of your own yet'), msg('Documents you create in any space will appear here.')] },
  get recent() { return [msg('No recent documents'), msg('Create a page or open one in a space to get started.')] },
  get favorites() { return [msg('No favorites yet'), msg('Star a document to keep it here.')] },
  get shared() { return [msg('No shared documents'), msg('Documents shared with you or your groups will appear here.')] },
  get trash() { return [msg('Trash is empty'), msg('Deleted documents appear here so you can restore them later.')] },
}
const activity = {
  get recent() { return msg('Visited / updated') },
  get favorites() { return msg('Favorited') },
  get shared() { return msg('Updated') },
  get trash() { return msg('Deleted') },
}
const sources = {
  get personal() { return msg('My space') },
  get workspace() { return msg('Workspace') },
  get direct() { return msg('Direct') },
  get parent() { return msg('Parent page') },
  get public() { return msg('Public') },
}

function DriveActions({ doc, trash }: { doc: DriveDocument; trash: boolean }) {
  const { id, title, capabilities } = doc
  if (trash) return (
    <div className="fl-drive-row-actions">
      <Button size="sm" actionKey={'trash:' + id} disabled={doc.needsParentRestore || !capabilities.canRead}
        title={doc.needsParentRestore ? msg('Restore the parent page first') : !capabilities.canRead ? msg('Read access required') : msg('Restore document')}
        onClick={async () => {
          await api(docPath(id) + '/restore', { method: 'POST' })
          notify.success(msg('Document restored'))
          await documentChanged({ type: 'restored', id, spaceId: doc.spaceId })
        }}>{msg('Restore')}</Button>
      <IconButton icon="trash" size="sm" label={msg('Delete permanently')} actionKey={'trash:' + id} variant="danger"
        onClick={async () => {
          if (!await confirm({ title: msg('Delete permanently?'), tone: 'danger', confirmLabel: msg('Delete permanently'),
            message: msg('“{title}” and its attachments will be deleted forever. This can’t be undone.', { title }) })) return
          await api(docPath(id) + '?purge=1', { method: 'DELETE' })
          notify.success(msg('Document permanently deleted'))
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
  const access = canManageAccess ? msg('Can manage') : canWrite ? msg('Can edit') : canComment ? msg('Can comment')
    : canSuggest ? msg('Can suggest') : canReview ? msg('Can review') : msg('Can view')
  const location = [doc.spaceName, doc.parentTitle].filter(Boolean).join(' / ')
  const name = <><Icon name={doc.docType === 'folder' ? 'folder' : 'file'} size={17} /><span>{doc.title}</span></>
  return (
    <tr onContextMenu={e => {
      if (!trash && !(e.target as HTMLElement).closest('a, button')) contextMenu(e, doc)
    }}>
      <td className="fl-drive-name">
        {trash ? <strong title={doc.title}>{name}</strong> : <Link to={'/docs/' + doc.id} title={doc.title}>{name}</Link>}
        {doc.excerpt && <div className="fl-drive-excerpt">{doc.excerpt}</div>}
        {doc.needsParentRestore && <small>{msg('Restore the parent page first')}</small>}
      </td>
      <td className="fl-drive-location"><div title={location}><Icon name="folder" size={14} /><span>{location}</span></div></td>
      <td className="fl-drive-owner"><div title={doc.ownerName}><Avatar name={doc.ownerName} size={22} /><span>{doc.ownerName}</span></div></td>
      {!trash && <td className="fl-drive-access">{sources[doc.accessSource]} · {access}</td>}
      <td className="fl-drive-date"><time dateTime={date} title={new Date(date).toLocaleString(getLocale())}>{formatRelativeTime(date)}</time></td>
      <td className="fl-drive-actions"><DriveActions doc={doc} trash={trash} /></td>
    </tr>
  )
}

export function DocumentList({ view: route }: { view: 'home' | 'trash' }) {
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
  const { data, settled, error, retry } = useDriveData<DriveResult>(DOCS_PATH + '?' + query, !!search.trim())
  const docsKey = pageKey('home-docs', selected)
  usePageData(docsKey, () => ({
    view: selected, documents: data?.documents.map(({ id, title, spaceName, ownerName, wordCount, updatedAt }) =>
      ({ id, title, spaceName, ownerName, wordCount, updatedAt })),
  }))
  const filtered = !!search.trim() || owner !== 'all' || page > 0
  const trash = view === 'trash'
  // An empty Trash needs no tools or warning, only the empty state. Until the first answer says whether
  // Trash is empty, show neither; a refresh keeps what the last answer said.
  const known = data ?? settled
  const hideTrashTools = trash && !filtered && (known === undefined || known.documents.length === 0)
  return (
    <section className="fl-drive-list" ref={top} {...pageDataContext(labelFor(selected), docsKey)}>
      {route === 'home' && (
        <Tabs className="fl-home-tabs" ariaLabel={msg('Home documents')} value={tab}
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
      {trash && !!data?.documents.length && (
        <Alert tone="warning">
          {msg('Restore a parent page before its subpages. Permanently deleting a page also deletes its files and can’t be undone.')}</Alert>
      )}
      {!hideTrashTools && <div className="fl-drive-tools">
        <SearchField value={search} onChange={next => { setPage(0); setSearch(next) }} placeholder={msg('Search by title, owner or location')} />
        <div className="fl-drive-filters">
          {route === 'trash' && <select className="fl-select" aria-label={msg('Filter by owner')} value={owner}
            onChange={e => { setPage(0); setOwner(e.target.value as typeof owner) }}>
            <option value="all">{msg('All owners')}</option><option value="mine">{msg('Owned by me')}</option><option value="others">{msg('Others')}</option>
          </select>}
          <select className="fl-select" aria-label={msg('Sort documents')} value={view === 'shared' && sort === 'updated' ? 'activity' : sort}
            onChange={e => { setPage(0); setSort(e.target.value as typeof sort) }}>
            <option value="activity">{trash ? msg('Recently deleted') : view === 'favorites' ? msg('Recently added') : view === 'shared' ? msg('Last updated') : msg('Last activity')}</option>
            {view !== 'shared' && <option value="updated">{msg('Last updated')}</option>}
            <option value="oldest">{msg('Oldest first')}</option><option value="title">{msg('Title A–Z')}</option>
          </select>
          <div role="group" aria-label={msg('Layout')} className="fl-drive-layout">
            {(['list', 'grid'] as const).map(layout => <IconButton key={layout} icon={layout} size="sm"
              label={layout === 'grid' ? msg('Grid view') : msg('List view')} aria-pressed={grid === (layout === 'grid')} onClick={() => {
                setGrid(layout === 'grid')
                try { localStorage.setItem('folio.driveLayout', layout) } catch { /* Storage may be disabled. */ }
              }} />)}
          </div>
        </div>
      </div>}
      {error ? <Alert tone="danger" action={<Button size="sm" onClick={retry}>{msg('Retry')}</Button>}>{error}</Alert> : (!data ? <LoadingStatus>{msg('Loading documents…')}</LoadingStatus>
        : !data.documents.length ? filtered ? <EmptyState icon="search" title={msg('No matching documents')}
          action={<Button onClick={() => { setPage(0); setSearch(''); setOwner('all') }}>{msg('Reset filters')}</Button>} />
          : <EmptyState icon={driveViews[view].icon} title={empty[selected][0]} description={empty[selected][1]} />
          : <table aria-label={labelFor(selected)} className={cx('fl-drive-table', grid && 'is-grid', trash && 'is-trash')}>
            <thead><tr>
              <th>{msg('Name')}</th><th>{msg('Location')}</th><th>{msg('Owner')}</th>{!trash && <th>{msg('Your access')}</th>}
              <th>{sort === 'updated' ? msg('Updated') : activity[view]}</th><th>{msg('Actions')}</th>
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
