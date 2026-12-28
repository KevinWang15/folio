import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { BINDINGS_PATH } from '#shared/access.ts'
import { docSharesPath } from '#shared/documents.ts'
import { MANAGED_DOCUMENTS_PATH, type ManagedDocument } from '#shared/drive.ts'
import { api } from '../api.ts'
import { useDocumentActions } from '../workspace/documentMenuContext.ts'
import { notify } from '../lib/notify.ts'
import { Badge, Alert, Button, confirm, EmptyState, Icon, LoadingStatus, type IconName } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { documentChanged } from '../workspace/documentActions.ts'
import { useDriveData } from './useDriveData.ts'
import { DrivePager, DriveSearch } from './DriveControls.tsx'

function isPrivate(doc: ManagedDocument) {
  return !(doc.workspace || doc.inherited || doc.published || doc.links || doc.collaborators.length)
}

const filters = [
  { label: 'All managed', icon: 'file', matches: () => true },
  { label: 'Private', icon: 'lock', matches: isPrivate },
  { label: 'People & groups', icon: 'users', matches: d => !!(d.collaborators.length || d.pendingInvitations) },
  { label: 'Workspace', icon: 'org', matches: d => d.workspace },
  { label: 'From parent', icon: 'folder', matches: d => d.inherited },
  { label: 'Public & links', icon: 'globe', matches: d => d.published || !!d.links },
] satisfies { label: string; icon: IconName; matches: (d: ManagedDocument) => boolean }[]

function Audience({ doc }: { doc: ManagedDocument }) {
  return (
    <div className="fl-permissions-badges">
      {doc.published && <Badge tone="accent"><Icon name="globe" size={12} /> Public</Badge>}
      {!!doc.links && <Badge><Icon name="link" size={12} /> {doc.links} {doc.links === 1 ? 'link' : 'links'}</Badge>}
      {!!doc.collaborators.length && <Badge>Invited</Badge>}
      {isPrivate(doc) && <Badge><Icon name="lock" size={12} /> Private</Badge>}
      {(doc.workspace || doc.inherited) && <Badge>Inherited</Badge>}
    </div>
  )
}

export function Permissions() {
  const { data, error, retry } = useDriveData<{ documents: ManagedDocument[] }>(MANAGED_DOCUMENTS_PATH)
  const [filter, setFilter] = useState(filters[0])
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const { open } = useDocumentActions()
  const manageAccess = ({ id, title, canShare }: ManagedDocument) => {
    setSelected(new Set())
    open({ kind: 'share', doc: { id, title, capabilities: { canShare, canManageAccess: true } } })
  }
  const top = useRef<HTMLDivElement>(null)
  const { busy, run } = usePendingAction('restrict-document-access')
  if (error) return <Alert tone="danger">{error} <Button size="sm" onClick={retry}>Retry</Button></Alert>
  if (!data) return <LoadingStatus>Loading permissions…</LoadingStatus>
  const { documents } = data
  const byId = new Map(documents.map(doc => [doc.id, doc]))
  const query = search.trim().toLowerCase()
  const matches = documents.filter(d => filter.matches(d) && (!query ||
    [d.title, d.spaceName, d.parentTitle, d.ownerName, ...d.collaborators.flatMap(c => [c.name, c.username])]
      .some(text => text?.toLowerCase().includes(query))))
  const size = 30
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / size) - 1))
  const rows = matches.slice(current * size, (current + 1) * size)
  const chosen = rows.filter(d => selected.has(d.id))
  const resetPage = (next = 0) => { setPage(next); setSelected(new Set()) }
  const paths = chosen.flatMap(d => [
    ...d.directLinks.map(id => docSharesPath(d.id) + '/' + id),
    ...d.directPublications.map(id => BINDINGS_PATH + '/' + id),
  ])
  const restrict = () => run(async () => {
    const affected = chosen.filter(d => d.directLinks.length || d.directPublications.length)
    if (!paths.length || !await confirm({
      title: 'Remove public access and links?',
      message: <>
        Revoke {paths.length} direct {paths.length === 1 ? 'grant' : 'grants'} on {affected.length} selected {affected.length === 1 ? 'page' : 'pages'}.
        {affected.some(d => d.coversSubtree) && <strong> This also affects subpages covered by those grants.</strong>}
        {' '}Access granted from outside the selection, individual and group grants, and invitations stay in place. Revoked links can’t be recovered.
      </>,
      tone: 'danger', confirmLabel: 'Remove access',
    })) return

    // Freeze the reviewed IDs. Existing write endpoints reauthorize each
    // removal, audit it and invalidate live sessions. Never revoke new grants.
    let failures = 0
    for (const path of paths) {
      try { await api(path, { method: 'DELETE' }) } catch { failures++ }
    }
    if (failures) notify.error(`${failures} of ${paths.length} changes could not be confirmed. Review the refreshed access list.`)
    else notify.success('Removed direct public access and share links.')
    setSelected(new Set())
    documentChanged()
  })

  return (
    <div className="fl-permissions" ref={top}>
      <p className="fl-muted">Review the documents you manage. Access from a parent page, space or organization can only be changed at its source.</p>
      <div className="fl-permissions-stats" role="group" aria-label="Filter by access">
        {filters.map(item => <button key={item.label} type="button" disabled={busy} aria-pressed={filter === item}
          onClick={() => { setFilter(item); resetPage() }}>
          <span><Icon name={item.icon} size={16} />{item.label}</span>
          <strong>{documents.filter(item.matches).length}</strong>
        </button>)}
      </div>
      <div className="fl-drive-tools">
        <DriveSearch value={search} onChange={next => { setSearch(next); resetPage() }} placeholder="Search titles, locations or people" />
        {chosen.length ? <div className="fl-permissions-bulk">
          <span>{chosen.length} selected</span>
          <Button size="sm" variant="danger" busy={busy} disabled={!paths.length} onClick={restrict}>Remove public access &amp; links</Button>
          {!paths.length && <span>No direct publications or links to remove</span>}
        </div> : <span className="fl-muted fl-small">Select pages to remove public access and links in bulk.</span>}
      </div>
      {!documents.length ? <EmptyState icon="shield" title="No managed documents" description="Pages where you can review and manage permissions will appear here." />
        : !rows.length ? <EmptyState icon="search" title="No matching documents" action={<Button onClick={() => {
          setFilter(filters[0]); setSearch(''); resetPage()
        }}>Reset filters</Button>} />
          : <table className="fl-permissions-table" aria-label="Document permissions">
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all on this page" disabled={busy}
                ref={el => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < rows.length }}
                checked={chosen.length === rows.length} onChange={e => setSelected(new Set(e.target.checked ? rows.map(d => d.id) : []))} /></th>
              <th>Document name</th><th>Visibility</th><th>Inherited from</th><th>Direct access</th><th>Link security</th><th>Actions</th>
            </tr></thead>
            <tbody>{rows.map(doc => {
              const location = [doc.spaceName, doc.parentTitle].filter(Boolean).join(' / ')
              const names = doc.collaborators.map(c => c.name).join(', ')
              return (
                <tr key={doc.id} className={selected.has(doc.id) ? 'is-selected' : undefined}>
                  <td><input type="checkbox" disabled={busy} aria-label={'Select ' + doc.title} checked={selected.has(doc.id)}
                    onChange={e => {
                      const next = new Set(selected)
                      if (e.target.checked) next.add(doc.id)
                      else next.delete(doc.id)
                      setSelected(next)
                    }} /></td>
                  <td className="fl-drive-name">
                    <Link to={'/docs/' + doc.id} title={doc.title}><Icon name="file" size={16} /><span>{doc.title}</span></Link>
                    <small title={location}>{location}</small>
                  </td>
                  <td><Audience doc={doc} /></td>
                  <td data-label="Inherited from">
                    {doc.workspace && <div>Workspace</div>}
                    {!doc.inherited && !doc.workspace && 'None'}
                    {doc.inherited && !doc.managedSources.length && 'Parent page'}
                    {doc.managedSources.map(id => {
                      const source = byId.get(id)!
                      return <button key={id} type="button" className="fl-permissions-source" title={'Manage access on ' + source.title}
                        disabled={busy} onClick={() => manageAccess(source)}>{source.title}</button>
                    })}
                  </td>
                  <td data-label="Direct access">
                    <div className="fl-permissions-names" title={names}>{names || 'None'}</div>
                    {!!doc.pendingInvitations && <small>{doc.pendingInvitations} pending</small>}
                  </td>
                  <td data-label="Link security">
                    {!doc.links ? 'No links' : <>
                      <div>{!doc.signedInLinks ? 'Anyone with link' : doc.signedInLinks === doc.links ? 'Sign-in required' : 'Mixed audiences'}</div>
                      <small>{doc.protectedLinks ? `${doc.protectedLinks} of ${doc.links} with password` : 'No password'}</small>
                    </>}
                  </td>
                  <td><Button className="fl-permissions-edit" size="sm" disabled={busy} onClick={() => manageAccess(doc)}>Manage access</Button></td>
                </tr>
              )
            })}</tbody>
          </table>}
      <DrivePager page={current} hasMore={matches.length > (current + 1) * size} onChange={next => {
        resetPage(next)
        top.current?.scrollIntoView({ block: 'start' })
      }} />
    </div>
  )
}
