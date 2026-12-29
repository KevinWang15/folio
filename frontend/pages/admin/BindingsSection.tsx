import { msg } from '../../i18n/messages.ts'
import { useMemo, useState } from 'react'
import { BINDINGS_PATH, ORG_PATH, ROLES_PATH, type BindingView, type NewBinding, type OrgTreeView, type PersonLookupItem, type RoleView } from '#shared/access.ts'
import { BINDABLE_AT, DOCUMENT_REACHES, ORG_REACHES, type BindingScope, type DocumentReach, type OrgReach } from '#shared/capabilities.ts'
import { api, ApiError } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, confirm, EmptyState, Field, Icon, IconButton, LoadingStatus, Modal, SearchField } from '../../ui/index.ts'
import { useWorkspace } from '../../workspace/WorkspaceProvider.tsx'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'
import { ORG_REACH_LABELS, SCOPE_LABELS } from './labels.ts'
import { DocumentPicker, SubjectPicker } from './shared.tsx'

const subjectKey = (b: BindingView) => b.subject.type === 'anyone' ? 'anyone' : b.subject.type + ':' + b.subject.id
const subjectName = (b: BindingView) => b.subject.type === 'anyone' ? msg('Anyone') : b.subject.name
const subjectOrder = (b: BindingView) => b.subject.type === 'anyone' ? 0 : b.subject.type === 'group' ? 1 : 2

export function BindingsSection() {
  const { canGlobal, canAnyOrg } = useSession()
  const bindings = useResource<{ bindings: BindingView[] }>(BINDINGS_PATH)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const canWrite = canGlobal('global-binding.write') || canAnyOrg('org-binding.write')

  // One block per subject: anyone, then groups, then people, each alphabetical.
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = (bindings.data?.bindings ?? []).filter(b => !q || [
      subjectName(b), b.subject.type === 'user' ? b.subject.username : '', b.role.name, b.scopeLabel,
    ].some(text => text.toLowerCase().includes(q)))
    rows.sort((a, b) => subjectOrder(a) - subjectOrder(b) || subjectName(a).localeCompare(subjectName(b))
      || a.role.name.localeCompare(b.role.name) || a.scopeLabel.localeCompare(b.scopeLabel))
    const out: { key: string; rows: BindingView[] }[] = []
    for (const row of rows) {
      const key = subjectKey(row)
      if (out.at(-1)?.key === key) out.at(-1)!.rows.push(row)
      else out.push({ key, rows: [row] })
    }
    return out
  }, [bindings.data, search])
  const total = bindings.data?.bindings.length ?? 0
  const shown = groups.reduce((n, g) => n + g.rows.length, 0)

  const remove = async (b: BindingView) => {
    if (!await confirm({
      title: msg('Remove role binding'),
      message: msg('Remove {name} binding on {scopeLabel}?', { name: b.role.name, scopeLabel: b.scopeLabel }),
      confirmLabel: msg('Remove'), tone: 'danger',
    })) return
    try {
      await api(`${BINDINGS_PATH}/${b.id}`, { method: 'DELETE' })
      notify.success(msg('Binding removed'))
      bindings.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Could not delete binding'))
    }
  }

  return (
    <PageSection
      title={msg('Role bindings')}
      description={msg('Each binding gives a person, group or everyone one role at a place: the whole workspace, an organization, a space or a page.')}
      actions={canWrite && <Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>{msg('Add binding')}</Button>}
    >
      <Loaded error={bindings.error} loading={!bindings.data} retry={bindings.reload}>{() => !total
        ? <EmptyState icon="key" title={msg('No bindings visible')} description={msg('Add role bindings to grant access across global, org, space, or document scopes.')} />
        : <>
          <div className="fl-sections__toolbar">
            <SearchField value={search} onChange={setSearch} placeholder={msg('Filter bindings by user, group, role, or scope…')} />
            <span className="fl-faint fl-small">{msg('{shown} of {total} bindings', { shown, total })}</span>
          </div>
          {!shown ? <EmptyState icon="search" title={msg('No matching bindings')} /> : (
            <div className="fl-bindings">
              {groups.map(({ key, rows }) => (
                <section key={key} className="fl-card fl-bindings__group">
                  <header><Subject binding={rows[0]!} /></header>
                  <ul>
                    {rows.map(b => (
                      <li key={b.id}>
                        <div className="fl-bindings__role"><strong>{b.role.name}</strong> <Badge>{SCOPE_LABELS[b.role.scope]}</Badge></div>
                        <div className="fl-bindings__where">
                          {b.scopeLabel}{b.scope.kind === 'document' && ' · ' + (b.scope.reach ?? 'self')}
                          {b.inherited && <> <Badge>{msg('Inherited')}</Badge></>}
                        </div>
                        <div className="fl-bindings__action">
                          {b.removable !== false && <IconButton size="sm" icon="trash" label={msg('Remove binding')} actionKey={'binding:' + b.id} onClick={() => remove(b)} />}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>}</Loaded>
      {adding && <AddBindingDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); bindings.reload() }} />}
    </PageSection>
  )
}

function Subject({ binding: b }: { binding: BindingView }) {
  if (b.subject.type === 'anyone') return (
    <div className="fl-sections__person">
      <span className="fl-share__anyone"><Icon name="globe" size={15} /></span>
      <div><strong>{msg('Anyone')}</strong><span>{msg('Including people who are not signed in')}</span></div>
    </div>
  )
  return (
    <div className="fl-sections__person">
      <Avatar name={b.subject.name} size={28} shape={b.subject.type === 'group' ? 'square' : 'circle'} />
      <div>
        <strong>{b.subject.name}</strong>
        <span>{b.subject.type === 'group' ? msg('Group') : '@' + b.subject.username}</span>
      </div>
    </div>
  )
}

function AddBindingDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { spaces } = useWorkspace()
  const roles = useResource<{ roles: RoleView[] }>(ROLES_PATH)
  const org = useResource<OrgTreeView>(ORG_PATH)
  const [everyone, setEveryone] = useState(false)
  const [subject, setSubject] = useState<PersonLookupItem | null>(null)
  const [roleId, setRoleId] = useState('')
  const [kind, setKind] = useState<BindingScope['kind']>('global')
  const [orgId, setOrgId] = useState('')
  const [reach, setReach] = useState<OrgReach>('descendants')
  const [spaceId, setSpaceId] = useState('')
  const [docId, setDocId] = useState('')
  const [docReach, setDocReach] = useState<DocumentReach>('self')
  const [error, setError] = useState<string | null>(null)

  const roleList = roles.data?.roles ?? []
  const role = roleList.find(r => r.id === roleId) ?? roleList[0]
  const kinds: readonly BindingScope['kind'][] = role ? BINDABLE_AT[role.scope] : ['global']
  const where = kinds.includes(kind) ? kind : kinds[0] ?? 'global'
  const tree = org.data
  const nodeId = orgId || tree?.rootId || ''
  const space = spaceId || spaces[0]?.id || ''

  const submit = async () => {
    if (!role) return
    setError(null)
    let scope: BindingScope
    if (where === 'global') scope = { kind: 'global' }
    else if (where === 'organization') scope = { kind: 'organization', nodeId, reach }
    else if (where === 'space') scope = { kind: 'space', spaceId: space }
    else {
      if (!docId.trim()) {
        setError(msg('Select a target document.'))
        return
      }
      scope = { kind: 'document', documentId: docId.trim(), reach: docReach }
    }
    const to: NewBinding['subject'] = everyone ? { type: 'anyone' } : { type: subject!.kind, id: subject!.id }
    try {
      await api(BINDINGS_PATH, { method: 'POST', body: { subject: to, roleId: role.id, scope } })
      notify.success(msg('Role binding created'))
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Could not create binding.'))
    }
  }

  return (
    <Modal open onClose={onClose} title={msg('Add role binding')} footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" disabled={!role || (!everyone && !subject)} actionKey="new-binding" onClick={submit}>{msg('Create binding')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      {roles.error && <Alert tone="danger">{roles.error}</Alert>}
      <label className="fl-check">
        <input type="checkbox" checked={everyone} onChange={e => setEveryone(e.target.checked)} />
        {msg('Grant to anyone, including people who are not signed in')}
      </label>
      {!everyone && <SubjectPicker label={msg('Person or group')} value={subject} onChange={setSubject} />}
      {/* Where a role can be granted depends on the role, so both wait for the role list. */}
      {!roles.data ? !roles.error && <LoadingStatus>{msg('Loading roles…')}</LoadingStatus> : <>
      <Field label={msg('Role')}>
        <select className="fl-select" value={role?.id ?? ''} onChange={e => setRoleId(e.target.value)}>
          {(['global', 'organization', 'space', 'document'] as const).map(scope => {
            const list = roleList.filter(r => r.scope === scope)
            return !!list.length && <optgroup key={scope} label={SCOPE_LABELS[scope]}>
              {list.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </optgroup>
          })}
        </select>
      </Field>
      <Field label={msg('Where')}>
        <select className="fl-select" value={where} onChange={e => setKind(e.target.value as BindingScope['kind'])}>
          {kinds.map(k => <option key={k} value={k}>{k === 'global' ? msg('Whole workspace') : SCOPE_LABELS[k]}</option>)}
        </select>
      </Field>
      </>}
      {where === 'organization' && tree && <>
        <Field label={msg('Organization')}>
          <select className="fl-select" value={nodeId} onChange={e => setOrgId(e.target.value)}>
            {tree.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
          </select>
        </Field>
        <Field label={msg('Reach')}>
          <select className="fl-select" value={reach} onChange={e => setReach(e.target.value as OrgReach)}>
            {ORG_REACHES.map(r => <option key={r} value={r}>{ORG_REACH_LABELS[r]}</option>)}
          </select>
        </Field>
      </>}
      {where === 'space' && <Field label={msg('Space')}>
        <select className="fl-select" value={space} onChange={e => setSpaceId(e.target.value)}>
          {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>}
      {where === 'document' && <>
        <DocumentPicker value={docId} onChange={id => { setDocId(id); setDocReach('self') }} label={msg('Target document')} />
        <Field label={msg('Pages covered')}>
          <select className="fl-select" value={docReach} onChange={e => setDocReach(e.target.value as DocumentReach)}>
            {DOCUMENT_REACHES.map(r => <option key={r} value={r}>{{
              self: msg('This page only'), children: msg('Direct subpages only'), descendants: msg('All subpages only'),
              subtree: msg('This page and all subpages'),
            }[r]}</option>)}
          </select>
        </Field>
      </>}
    </Modal>
  )
}
