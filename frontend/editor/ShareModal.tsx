import { useCallback, useEffect, useState } from 'react'
import { BINDINGS_PATH, PEOPLE_PATH, ROLES_PATH, type BindingView, type PersonLookupItem, type RoleView } from '#shared/access.ts'
import { docSharesPath, type CreatedShareLinkResponse, type ShareLinkRole, type ShareLinkScope, type ShareLinkView,
  type SharingDetails, type SharingScope } from '#shared/documents.ts'
import { api } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { coverageLabel } from '../lib/sharedPages.ts'
import { formatDateTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Badge, Button, confirm, CopyButton, Field, LoadingStatus, Modal, QRCode, Tabs } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { SharingScopePicker } from './SharingScopePicker.tsx'

type Tab = 'people' | 'links' | 'publish'
interface ShareProps {
  open: boolean
  onClose: () => void
  documentId: string
  documentTitle: string
  canShare: boolean
  canManageAccess: boolean
}

const roles = { viewer: 'Can view', commenter: 'Can comment & suggest', editor: 'Can edit' }

function Permission({ value, onChange }: { value: ShareLinkRole; onChange: (role: ShareLinkRole) => void }) {
  return <Field label="Permission">
    <select className="fl-select" value={value} onChange={e => onChange(e.target.value as ShareLinkRole)}>
      {Object.entries(roles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  </Field>
}

function Directory({ roles, grant, busy }: {
  roles: RoleView[]
  grant: (person: PersonLookupItem, role: string) => void
  busy: boolean
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<PersonLookupItem>()
  const [people, setPeople] = useState<PersonLookupItem[]>([])
  const [role, setRole] = useState(roles.find(r => r.name === 'DocViewer')?.id ?? '')
  useEffect(() => {
    if (!query.trim() || selected) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api<{ items: PersonLookupItem[] }>(PEOPLE_PATH + '?q=' + encodeURIComponent(query), { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setPeople(res.items) })
        .catch(err => { if (!abort.signal.aborted) notify.error(err.message) })
    }, 180)
    return () => { clearTimeout(timer); abort.abort() }
  }, [query, selected])
  return <details>
    <summary>Add from the directory</summary>
    <div className="fl-share__fields">
      <Field label="Person or group">
        <input className="fl-input" placeholder="Search directory…" value={selected?.name ?? query}
          onChange={e => { setSelected(undefined); setPeople([]); setQuery(e.target.value) }} />
      </Field>
      <Field label="Document role">
        <select className="fl-select" value={role} onChange={e => setRole(e.target.value)}>
          {!role && <option value="">Choose a role</option>}
          {roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </Field>
      <Button disabled={busy || !selected || !role} onClick={() => selected && grant(selected, role)}>Grant</Button>
    </div>
    {!selected && people.map(person => (
      <button key={person.id} type="button" className="fl-menu__item" onClick={() => setSelected(person)}>
        <Badge>{person.kind}</Badge> {person.name} <span className="fl-muted">{person.subtitle}</span>
      </button>
    ))}
  </details>
}

// Unmount on dismissal to clear the one-time link, password and reach selection.
export function ShareModal(props: ShareProps) {
  return props.open ? <SharingDialog {...props} /> : null
}

function SharingDialog({ onClose, documentId, documentTitle, canShare, canManageAccess }: ShareProps) {
  const { canGlobal } = useSession()
  const directory = canManageAccess && canGlobal('role.read') && canGlobal('people.read')
  const [tab, setTab] = useState<Tab>(canManageAccess ? 'people' : 'links')
  const [details, setDetails] = useState<SharingDetails>()
  const [bindings, setBindings] = useState<BindingView[]>([])
  const [docRoles, setDocRoles] = useState<RoleView[]>([])
  const [links, setLinks] = useState<ShareLinkView[]>([])
  const [loadError, setLoadError] = useState('')
  const [scope, setScope] = useState<SharingScope>({})
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<ShareLinkRole>('viewer')
  const [audience, setAudience] = useState<ShareLinkScope>('anyone')
  const [password, setPassword] = useState('')
  const [expires, setExpires] = useState('30')
  const [allowExport, setAllowExport] = useState(true)
  const [includeReview, setIncludeReview] = useState(false)
  const [created, setCreated] = useState<CreatedShareLinkResponse>()
  const { busy, run } = usePendingAction('sharing:' + documentId)
  const base = '/api/docs/' + documentId
  const publicUrl = new URL(withBase('/p/' + documentId), window.location.origin).href

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [data, b, r, l] = await Promise.all([
        api<SharingDetails>(base + '/sharing', { signal }),
        canManageAccess && api<{ bindings: BindingView[] }>(BINDINGS_PATH + '?kind=document&targetId=' + documentId, { signal }),
        directory && api<{ roles: RoleView[] }>(ROLES_PATH, { signal }),
        canShare && api<{ links: ShareLinkView[] }>(docSharesPath(documentId), { signal }),
      ])
      if (signal?.aborted) return
      setDetails(data)
      if (b) setBindings(b.bindings)
      if (r) setDocRoles(r.roles.filter(item => item.scope === 'document'))
      if (l) setLinks(l.links)
      setLoadError('')
    } catch (err) {
      if (!signal?.aborted) setLoadError(err instanceof Error ? err.message : 'Unable to load access settings.')
    }
  }, [base, canManageAccess, canShare, directory, documentId])

  useEffect(() => {
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void load(abort.signal) })
    return () => abort.abort()
  }, [load])

  const change = (action: () => Promise<void>, message: string) => run(async () => {
    await action()
    notify.success(message)
    setScope({})
    await load()
  })
  const remove = async (path: string, label: string, message: string) => {
    if (!await confirm({ title: label, message, confirmLabel: label, tone: 'danger' })) return
    await change(async () => {
      await api(path, { method: 'DELETE' })
      if (created && path === docSharesPath(documentId) + '/' + created.link.id) setCreated(undefined)
    }, 'Sharing updated')
  }
  const removeGrant = (b: BindingView, label: string) => remove(BINDINGS_PATH + '/' + b.id, label,
    'This removes the grant for all pages it covers. Other grants and share links will keep working.')
  const publicGrants = bindings.filter(b => b.subject.type === 'anyone')
  const published = publicGrants.filter(b => !b.inherited && b.role.name === 'DocPublicReader')
  const picker = details && <SharingScopePicker pages={details.pages} value={scope} onChange={setScope} />
  const tabs: { value: Tab; label: string }[] = []
  if (canManageAccess) tabs.push({ value: 'people', label: 'People' })
  if (canShare) tabs.push({ value: 'links', label: 'Share links' })
  if (canManageAccess) tabs.push({ value: 'publish', label: 'Publish' })

  return <Modal open onClose={() => { if (!busy) onClose() }} title={'Share “' + documentTitle + '”'} wide>
    <Tabs<Tab> value={tab} ariaLabel="Share options" items={tabs} onChange={next => {
      if (busy || next === tab) return
      setTab(next)
      setScope({})
      setRole('viewer')
      setIncludeReview(false)
    }} />
    {loadError && <Alert tone="danger">{loadError} <Button size="sm" busy={busy} onClick={() => run(() => load())}>Retry</Button></Alert>}
    {created && tab === 'links' && <div className="fl-share__row fl-card">
      <QRCode value={created.url} size={88} />
      <div>
        <strong>Copy your link now. It’s shown only once.</strong>
        <p className="fl-small">{created.url}</p>
        <CopyButton value={created.url} label="Copy share URL" />
      </div>
    </div>}
    {!details && !loadError && <LoadingStatus>Loading access settings…</LoadingStatus>}
    {details && !loadError && <fieldset className="fl-share" disabled={busy}>
      {tab === 'people' && <>
        {(details.mailEnabled || directory) && <div className="fl-card fl-share__stack">
          {picker}
          {details.mailEnabled && <form className="fl-share__stack" onSubmit={e => {
            e.preventDefault()
            change(async () => {
              await api(base + '/invitations', { method: 'POST', body: { email, role, ...scope } })
              setEmail('')
            }, 'Invitation sent')
          }}>
            <div className="fl-share__fields">
              <Field label="Email address">
                <input type="email" className="fl-input" value={email} onChange={e => setEmail(e.target.value)}
                  placeholder="name@example.com" required maxLength={200} />
              </Field>
              <Permission value={role} onChange={setRole} />
              <Button type="submit" variant="primary" busy={busy} disabled={!email.trim()}>Invite</Button>
            </div>
            <p className="fl-muted fl-small">Invitations expire in 7 days. Accepted invitations include discussion and history until access is removed.</p>
          </form>}
          {directory && <Directory roles={docRoles} busy={busy} grant={(person, roleId) => change(async () => {
            await api(BINDINGS_PATH, { method: 'POST', body: {
              subject: { type: person.kind, id: person.id }, roleId, scope: { kind: 'document', documentId, ...scope },
            } })
          }, 'Access granted')} />}
        </div>}
        {!details.mailEnabled && <p className="fl-muted fl-small">Email invitations are unavailable. You can still create a share link.</p>}
        {details.invitations.length > 0 && <strong>Pending invitations</strong>}
        {details.invitations.map(item => <div key={item.id} className="fl-share__row">
          <div>{item.email} · {roles[item.role]}
            <p>{coverageLabel(item)} · Expires {formatDateTime(item.expiresAt)}</p>
          </div>
          <Button size="sm" onClick={() => remove('/api/invitations/' + item.id, 'Cancel invitation', item.email + ' will no longer be able to accept it.')}>Cancel</Button>
        </div>)}
        <strong>Who has access</strong>
        {bindings.map(b => <div key={b.id} className="fl-share__row">
          <div>{b.subject.type === 'anyone' ? 'Anyone' : b.subject.name} <Badge>{b.role.name}</Badge>
            <p>{b.inherited ? 'Inherited from ' + b.scopeLabel : 'Direct access'}
              {b.scope.kind === 'document' && ' · ' + coverageLabel(b.scope)}</p>
          </div>
          {!b.inherited && b.removable !== false && <Button size="sm" onClick={() => removeGrant(b, 'Remove access')}>Remove</Button>}
        </div>)}
        {!bindings.length && <p className="fl-muted">No document grants to show.</p>}
      </>}
      {tab === 'links' && <>
        <form className="fl-card fl-share__stack" onSubmit={e => {
          e.preventDefault()
          change(async () => {
            const res = await api<CreatedShareLinkResponse>(docSharesPath(documentId), {
              method: 'POST', body: { ...scope, role, accessScope: audience, password: password.trim() || null,
                allowExport, includeReview: role !== 'viewer' || includeReview, expiresInDays: expires ? Number(expires) : null },
            })
            setCreated(res)
            setPassword('')
          }, 'Share link created')
        }}>
          {picker}
          <div className="fl-share__fields">
            <Field label="Who can open the link">
              <select className="fl-select" value={audience} onChange={e => setAudience(e.target.value as ShareLinkScope)}>
                <option value="anyone">Anyone with the link</option>
                <option value="signed_in">Anyone signed in to Folio</option>
              </select>
            </Field>
            <Permission value={role} onChange={setRole} />
            <Field label="Expires">
              <select className="fl-select" value={expires} onChange={e => setExpires(e.target.value)}>
                {[7, 30, 90].map(days => <option key={days} value={days}>{days} days</option>)}
                <option value="">Never</option>
              </select>
            </Field>
          </div>
          <Field label="Password (optional)">
            <input className="fl-input" type="password" autoComplete="new-password" placeholder="At least 8 characters"
              minLength={8} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} />
          </Field>
          <label><input type="checkbox" checked={allowExport} onChange={e => setAllowExport(e.target.checked)} /> Allow Markdown and HTML export</label>
          <label><input type="checkbox" disabled={role !== 'viewer'} checked={role !== 'viewer' || includeReview}
            onChange={e => setIncludeReview(e.target.checked)} /> Include discussion and version history</label>
          <Button type="submit" variant="primary" icon="link" busy={busy}>Create link</Button>
        </form>
        {links.length > 0 && <strong>Active links</strong>}
        {links.map(link => <div key={link.id} className="fl-share__row">
          <div><code>{link.tokenPreview}</code> · {roles[link.role]} {link.hasPassword && <Badge>Password</Badge>}
            <p>{coverageLabel(link)} · {link.accessScope === 'anyone' ? 'Anyone with link' : 'Sign-in required'}
              {link.includeReview && ' · History'}{link.allowExport && ' · Export'}</p>
            <p>{link.expiresAt ? 'Expires ' + formatDateTime(link.expiresAt) : 'Never expires'}</p>
          </div>
          <Button size="sm" onClick={() => remove(docSharesPath(documentId) + '/' + link.id, 'Revoke link',
            'Anyone relying on this link will lose access to the shared pages and files.')}>Revoke</Button>
        </div>)}
      </>}
      {tab === 'publish' && <>
        <p>Anyone on the internet can read published pages and download their files. No sign-in or secret link is required. Discussion and history stay private.</p>
        {publicGrants.length > published.length && <Alert tone="warning">Other grants for “Anyone” also exist. Check People before changing public access.</Alert>}
        {published.length ? <>
          <div className="fl-share__row fl-card">
            <div><Badge tone="success">Published</Badge><p><a href={publicUrl} target="_blank" rel="noreferrer">{publicUrl}</a></p></div>
            <CopyButton value={publicUrl} label="Copy public URL" />
          </div>
          {published.map(b => <div key={b.id} className="fl-share__row">
            <div>{b.scope.kind === 'document' && coverageLabel(b.scope)}</div>
            <Button size="sm" variant="danger" onClick={() => removeGrant(b, 'Unpublish')}>Unpublish</Button>
          </div>)}
        </> : <div className="fl-card fl-share__stack">
          {picker}
          <Button variant="primary" busy={busy} onClick={async () => {
            if (await confirm({ title: 'Publish to the web?', message: coverageLabel(scope) + '. Anyone can read these pages and download all their files.', confirmLabel: 'Publish' })) {
              await change(() => api<void>(base + '/publish', { method: 'POST', body: scope }), 'Published to the web')
            }
          }}>Publish to the web</Button>
        </div>}
      </>}
    </fieldset>}
  </Modal>
}
