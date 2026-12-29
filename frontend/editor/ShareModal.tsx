import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useState } from 'react'
import { BINDINGS_PATH, PEOPLE_PATH, ROLES_PATH, type BindingView, type PersonLookupItem, type RoleView } from '#shared/access.ts'
import { docSharesPath, type CreatedShareLinkResponse, type SharingRole, type ShareLinkScope, type ShareLinkView,
  type SharingDetails, type SharingScope } from '#shared/documents.ts'
import { api } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { coverageLabel } from '../lib/sharedPages.ts'
import { formatDateTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, confirm, CopyButton, Field, Icon, LoadingStatus, Modal, QRCode, Tabs } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { SharingScopePicker } from './SharingScopePicker.tsx'

type Tab = 'people' | 'links' | 'publish'
interface ShareProps {
  onClose: () => void
  documentId: string
  documentTitle: string
  canShare: boolean
  canManageAccess: boolean
}

const roles = { get viewer() { return msg('Can view') }, get reviewer() { return msg('Can review') }, get commenter() { return msg('Can comment & suggest') }, get editor() { return msg('Can edit') } }

// Built-in document roles read as permissions. Custom roles keep their names.
function roleLabel(name: string) {
  switch (name) {
    case 'DocViewer': return roles.viewer
    case 'DocReviewer': return roles.reviewer
    case 'DocCommenter': return roles.commenter
    case 'DocEditor': return roles.editor
    case 'DocManager': return msg('Can manage')
    default: return name
  }
}

// One entry per person, group or audience, listing each grant that applies.
function bySubject(bindings: BindingView[]) {
  const subjects = new Map<string, { subject: BindingView['subject']; grants: BindingView[] }>()
  for (const b of bindings) {
    const key = b.subject.type === 'anyone' ? 'anyone' : b.subject.type + ':' + b.subject.id
    const entry = subjects.get(key) ?? { subject: b.subject, grants: [] }
    entry.grants.push(b)
    subjects.set(key, entry)
  }
  return [...subjects].map(([key, entry]) => ({ key, ...entry }))
}

export function SharingPermission({ value, onChange }: { value: SharingRole; onChange: (role: SharingRole) => void }) {
  const hint = value === 'viewer'
    ? msg('Read the saved pages and download their files.')
    : msg('Includes files, discussion, version history and live updates.')
  return <Field label={msg('Permission')} hint={hint}>
    <select className="fl-select" value={value} onChange={e => onChange(e.target.value as SharingRole)}>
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
    <summary>{msg('Add from the directory')}</summary>
    <div className="fl-share__fields">
      <Field label={msg('Person or group')}>
        <input className="fl-input" placeholder={msg('Search directory…')} value={selected?.name ?? query}
          onChange={e => { setSelected(undefined); setPeople([]); setQuery(e.target.value) }} />
      </Field>
      <Field label={msg('Document role')}>
        <select className="fl-select" value={role} onChange={e => setRole(e.target.value)}>
          {!role && <option value="">{msg('Choose a role')}</option>}
          {roles.map(r => <option key={r.id} value={r.id}>{roleLabel(r.name)}</option>)}
        </select>
      </Field>
      <Button disabled={busy || !selected || !role} onClick={() => selected && grant(selected, role)}>{msg('Grant')}</Button>
    </div>
    {!selected && people.map(person => (
      <button key={person.id} type="button" className="fl-menu__item" onClick={() => setSelected(person)}>
        <Badge>{person.kind}</Badge> {person.name} <span className="fl-muted">{person.subtitle}</span>
      </button>
    ))}
  </details>
}

// DocumentMenuProvider unmounts this dialog on dismissal to clear one-time secrets.
export function ShareModal({ onClose, documentId, documentTitle, canShare, canManageAccess }: ShareProps) {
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
  const [role, setRole] = useState<SharingRole>('viewer')
  const [audience, setAudience] = useState<ShareLinkScope>('anyone')
  const [password, setPassword] = useState('')
  const [expires, setExpires] = useState('30')
  const [allowExport, setAllowExport] = useState(true)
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
      if (!signal?.aborted) setLoadError(err instanceof Error ? err.message : msg('Unable to load access settings.'))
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
    }, msg('Sharing updated'))
  }
  const removeGrant = (b: BindingView, label: string) => remove(BINDINGS_PATH + '/' + b.id, label,
    msg('This removes the grant for all pages it covers. Other grants and share links will keep working.'))
  const publicGrants = bindings.filter(b => b.subject.type === 'anyone')
  const published = publicGrants.filter(b => !b.inherited && b.publication)
  const picker = details && <SharingScopePicker pages={details.pages} value={scope} onChange={setScope} />
  const tabs: { value: Tab; label: string }[] = []
  if (canManageAccess) tabs.push({ value: 'people', label: msg('People') })
  if (canShare) tabs.push({ value: 'links', label: msg('Share links') })
  if (canManageAccess) tabs.push({ value: 'publish', label: msg('Publish') })

  return <Modal open onClose={() => { if (!busy) onClose() }} title={msg('Share “{title}”', { title: documentTitle })} wide>
    <Tabs<Tab> value={tab} ariaLabel={msg('Share options')} items={tabs} onChange={next => {
      if (busy || next === tab) return
      setTab(next)
      setScope({})
      setRole('viewer')
    }} />
    {loadError && <Alert tone="danger" action={<Button size="sm" busy={busy} onClick={() => run(() => load())}>{msg('Retry')}</Button>}>{loadError}</Alert>}
    {created && tab === 'links' && <div className="fl-share__row fl-card">
      <QRCode value={created.url} size={88} />
      <div>
        <strong>{msg('Copy your link now. It’s shown only once.')}</strong>
        <p className="fl-small">{created.url}</p>
        <CopyButton value={created.url} label={msg('Copy share URL')} />
      </div>
    </div>}
    {!details && !loadError && <LoadingStatus>{msg('Loading access settings…')}</LoadingStatus>}
    {details && !loadError && <fieldset className="fl-share" disabled={busy}>
      {tab === 'people' && <>
        {(details.mailEnabled || directory) && <div className="fl-card fl-share__stack">
          {picker}
          {details.mailEnabled && <form className="fl-share__stack" onSubmit={e => {
            e.preventDefault()
            change(async () => {
              await api(base + '/invitations', { method: 'POST', body: { email, role, ...scope } })
              setEmail('')
            }, msg('Invitation sent'))
          }}>
            <div className="fl-share__fields">
              <Field label={msg('Email address')}>
                <input type="email" className="fl-input" value={email} onChange={e => setEmail(e.target.value)}
                  placeholder="name@example.com" required maxLength={200} />
              </Field>
              <SharingPermission value={role} onChange={setRole} />
              <Button type="submit" variant="primary" busy={busy} disabled={!email.trim()}>{msg('Invite')}</Button>
            </div>
            <p className="fl-muted fl-small">{msg('Invitations expire in 7 days. Recipients get the selected permission when they accept.')}</p>
          </form>}
          {directory && <Directory roles={docRoles} busy={busy} grant={(person, roleId) => change(async () => {
            await api(BINDINGS_PATH, { method: 'POST', body: {
              subject: { type: person.kind, id: person.id }, roleId, scope: { kind: 'document', documentId, ...scope },
            } })
          }, msg('Access granted'))} />}
        </div>}
        {!details.mailEnabled && <p className="fl-muted fl-small">{msg('Email invitations are unavailable. You can still create a share link.')}</p>}
        {details.invitations.length > 0 && <strong>{msg('Pending invitations')}</strong>}
        {details.invitations.map(item => <div key={item.id} className="fl-share__row">
          <div>{item.email} · {roles[item.role]}
            <p>{coverageLabel(item)} {msg('· Expires')} {formatDateTime(item.expiresAt)}</p>
          </div>
          <Button size="sm" onClick={() => remove('/api/invitations/' + item.id, msg('Cancel invitation'), msg('{email} will no longer be able to accept it.', { email: item.email }))}>{msg('Cancel')}</Button>
        </div>)}
        <strong>{msg('Who has access')}</strong>
        {bySubject(bindings).map(({ key, subject, grants }) => {
          const name = subject.type === 'anyone' ? msg('Anyone') : subject.name
          return <div key={key} className="fl-share__row fl-share__person">
            {subject.type === 'anyone' ? <span className="fl-share__anyone"><Icon name="globe" size={15} /></span>
              : <Avatar name={name} size={28} shape={subject.type === 'group' ? 'square' : 'circle'} />}
            <div>
              <strong>{name}</strong> {subject.type === 'group' && <Badge>{msg('Group')}</Badge>}
              {grants.map(b => <div key={b.id} className="fl-share__grant">
                <p><span>{roleLabel(b.role.name)}</span> · {b.inherited ? msg('Inherited from {source}', { source: b.scopeLabel }) : msg('Direct access')}
                  {b.scope.kind === 'document' && ' · ' + coverageLabel(b.scope)}</p>
                {!b.inherited && b.removable !== false && <Button size="sm" onClick={() => removeGrant(b, msg('Remove access'))}>{msg('Remove')}</Button>}
              </div>)}
            </div>
          </div>
        })}
        {!bindings.length && <p className="fl-muted">{msg('No document grants to show.')}</p>}
      </>}
      {tab === 'links' && <>
        <form className="fl-card fl-share__stack" onSubmit={e => {
          e.preventDefault()
          change(async () => {
            const res = await api<CreatedShareLinkResponse>(docSharesPath(documentId), {
              method: 'POST', body: { ...scope, role, accessScope: audience, password: password.trim() || null,
                allowExport, expiresInDays: expires ? Number(expires) : null },
            })
            setCreated(res)
            setPassword('')
          }, msg('Share link created'))
        }}>
          {picker}
          <div className="fl-share__fields">
            <Field label={msg('Who can open the link')}>
              <select className="fl-select" value={audience} onChange={e => setAudience(e.target.value as ShareLinkScope)}>
                <option value="anyone">{msg('Anyone with the link')}</option>
                <option value="signed_in">{msg('Anyone signed in to Folio')}</option>
              </select>
            </Field>
            <SharingPermission value={role} onChange={setRole} />
            <Field label={msg('Expires')}>
              <select className="fl-select" value={expires} onChange={e => setExpires(e.target.value)}>
                {[7, 30, 90].map(days => <option key={days} value={days}>{days} {msg('days')}</option>)}
                <option value="">{msg('Never')}</option>
              </select>
            </Field>
          </div>
          <Field label={msg('Password (optional)')}>
            <input className="fl-input" type="password" autoComplete="new-password" placeholder={msg('At least 8 characters')}
              minLength={8} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} />
          </Field>
          <label><input type="checkbox" checked={allowExport} onChange={e => setAllowExport(e.target.checked)} /> {msg('Allow Markdown and HTML export')}</label>
          <Button type="submit" variant="primary" icon="link" busy={busy}>{msg('Create link')}</Button>
        </form>
        {links.length > 0 && <strong>{msg('Active links')}</strong>}
        {links.map(link => <div key={link.id} className="fl-share__row">
          <div><code>{link.tokenPreview}</code> · {roles[link.role]} {link.hasPassword && <Badge>{msg('Password')}</Badge>}
            <p>{coverageLabel(link)} · {link.accessScope === 'anyone' ? msg('Anyone with link') : msg('Sign-in required')}
              {link.allowExport && ' · ' + msg('Export allowed')}</p>
            <p>{link.expiresAt ? msg('Expires {date}', { date: formatDateTime(link.expiresAt) }) : msg('Never expires')}</p>
          </div>
          <Button size="sm" onClick={() => remove(docSharesPath(documentId) + '/' + link.id, msg('Revoke link'),
            msg('Anyone relying on this link will lose access to the shared pages and files.'))}>{msg('Revoke')}</Button>
        </div>)}
      </>}
      {tab === 'publish' && <>
        <p>{msg('Anyone on the internet can read published pages and download their files. No sign-in or secret link is required. Discussion and history stay private.')}</p>
        {publicGrants.length > published.length && <Alert tone="warning">{msg('Other grants for “Anyone” also exist. Check People before changing public access.')}</Alert>}
        {published.length ? <>
          <div className="fl-share__row fl-card">
            <div><Badge tone="success">{msg('Published')}</Badge><p><a href={publicUrl} target="_blank" rel="noreferrer">{publicUrl}</a></p></div>
            <CopyButton value={publicUrl} label={msg('Copy public URL')} />
          </div>
          {published.map(b => <div key={b.id} className="fl-share__row">
            <div>{b.scope.kind === 'document' && coverageLabel(b.scope)}</div>
            <Button size="sm" variant="danger" onClick={() => removeGrant(b, msg('Unpublish'))}>{msg('Unpublish')}</Button>
          </div>)}
        </> : <div className="fl-card fl-share__stack">
          {picker}
          <Button variant="primary" busy={busy} onClick={async () => {
            if (await confirm({ title: msg('Publish to the web?'), message: coverageLabel(scope) + msg('. Anyone can read these pages and download all their files.'), confirmLabel: msg('Publish') })) {
              await change(() => api<void>(base + '/publish', { method: 'POST', body: scope }), msg('Published to the web'))
            }
          }}>{msg('Publish to the web')}</Button>
        </div>}
      </>}
    </fieldset>}
  </Modal>
}
