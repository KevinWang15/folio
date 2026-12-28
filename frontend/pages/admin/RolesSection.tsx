import { msg } from '../../i18n/messages.ts'
import { useState } from 'react'
import { ROLES_PATH, type RoleView } from '#shared/access.ts'
import { conditionsForCapability, ofScope, type CapabilityScope, type ConditionType } from '#shared/capabilities.ts'
import { api, ApiError } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Badge, Button, confirm, Field, MenuButton, Modal } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'
import { SCOPE_LABELS } from './labels.ts'

const SCOPES = ['global', 'organization', 'space', 'document'] as const

export function RolesSection() {
  const { canGlobal } = useSession()
  const roles = useResource<{ roles: RoleView[] }>(ROLES_PATH)
  const [editing, setEditing] = useState<RoleView | 'new' | null>(null)
  const canWrite = canGlobal('role.write')

  const remove = async (role: RoleView) => {
    if (!await confirm({
      title: msg('Delete custom role'),
      message: msg('Delete role "{name}"? Roles with active bindings cannot be deleted.', { name: role.name }),
      confirmLabel: msg('Delete'), tone: 'danger',
    })) return
    try {
      await api(`${ROLES_PATH}/${role.id}`, { method: 'DELETE' })
      notify.success(msg('Deleted role {name}', { name: role.name }))
      roles.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Cannot delete role'))
    }
  }

  return (
    <PageSection
      title={msg('Roles')}
      description={msg('A role is a named set of capabilities at one scope. Bind it to people or groups to grant access.')}
      actions={canWrite && <Button size="sm" variant="primary" icon="plus" onClick={() => setEditing('new')}>{msg('New role')}</Button>}
    >
      <Loaded error={roles.error} loading={!roles.data} retry={roles.reload}>{() => SCOPES.map(scope => {
        const list = roles.data!.roles.filter(role => role.scope === scope)
        if (!list.length) return null
        return (
          <div key={scope} className="fl-sections__group">
            <h3>{msg('{scope} roles', { scope: SCOPE_LABELS[scope] })}</h3>
            <div className="fl-role-grid">
              {list.map(role => (
                <article key={role.id} className="fl-card fl-role">
                  <header>
                    <strong>{role.name}</strong>
                    {!role.system && <Badge tone="accent">{msg('Custom')}</Badge>}
                    {!role.system && canWrite && <MenuButton size="sm" label={msg('Actions for {name}', { name: role.name })} actionKey={'role:' + role.id} entries={[
                      { kind: 'item', id: 'edit', icon: 'edit', label: msg('Edit'), onSelect: () => setEditing(role) },
                      { kind: 'sep', id: 'sep' },
                      { kind: 'item', id: 'delete', icon: 'trash', label: msg('Delete'), danger: true, onSelect: () => remove(role) },
                    ]} />}
                  </header>
                  {role.description && <p>{role.description}</p>}
                  <div className="fl-badges">
                    {role.permissions.map(p => (
                      <Badge key={p.capability}>
                        {p.capability}{p.conditions.length > 0 && ` (${p.conditions.map(c => c.type).join(', ')})`}
                      </Badge>
                    ))}
                  </div>
                  <footer>{msg('{count, plural, one {# active binding} other {# active bindings}}', { count: role.bindingCount })}</footer>
                </article>
              ))}
            </div>
          </div>
        )
      })}</Loaded>
      {editing && <RoleDialog role={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); roles.reload() }} />}
    </PageSection>
  )
}

function RoleDialog({ role, onClose, onSaved }: { role: RoleView | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(role?.name ?? '')
  const [description, setDescription] = useState(role?.description ?? '')
  const [scope, setScope] = useState<CapabilityScope>(role?.scope ?? 'document')
  const [selected, setSelected] = useState<Record<string, ConditionType[]>>(() =>
    Object.fromEntries(role?.permissions.map(p => [p.capability, p.conditions.map(c => c.type)]) ?? []))
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setError(null)
    const permissions = Object.entries(selected).map(([capability, conditions]) => ({ capability, conditions: conditions.map(type => ({ type })) }))
    if (!name.trim() || !permissions.length) {
      setError(msg('Enter a role name and select at least one capability.'))
      return
    }
    try {
      const body = { name: name.trim(), description: description.trim(), permissions }
      if (role) await api(`${ROLES_PATH}/${role.id}`, { method: 'PATCH', body })
      else await api(ROLES_PATH, { method: 'POST', body })
      notify.success(role ? msg('Custom role updated') : msg('Custom role created'))
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Could not save role.'))
    }
  }

  return (
    <Modal open onClose={onClose} title={role ? msg('Edit custom role') : msg('Create custom role')} wide footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" actionKey={`save-role:${role?.id ?? 'new'}`} onClick={save}>{role ? msg('Save role') : msg('Create role')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="fl-grid-2">
        <Field label={msg('Role name')}>
          <input className="fl-input" value={name} onChange={e => setName(e.target.value)} placeholder={msg('Editorial team')} />
        </Field>
        <Field label={msg('Capability scope')}>
          <select className="fl-select" value={scope} disabled={!!role} onChange={e => {
            setScope(e.target.value as CapabilityScope)
            setSelected({})
          }}>
            {SCOPES.map(s => <option key={s} value={s}>{SCOPE_LABELS[s]}</option>)}
          </select>
        </Field>
      </div>
      <Field label={msg('Description')}>
        <input className="fl-input" value={description} onChange={e => setDescription(e.target.value)} placeholder={msg('What this role grants')} />
      </Field>
      <fieldset className="fl-capabilities">
        <legend>{msg('Capabilities ({scope} scope)', { scope: SCOPE_LABELS[scope] })}</legend>
        {ofScope(scope).map(cap => {
          const checked = Object.hasOwn(selected, cap)
          const conditions = conditionsForCapability(cap)
          return (
            <div key={cap} className="fl-capability">
              <label>
                <input type="checkbox" checked={checked} onChange={e => setSelected(prev => {
                  const next = { ...prev }
                  if (e.target.checked) next[cap] = []
                  else delete next[cap]
                  return next
                })} />
                <code>{cap}</code>
              </label>
              {checked && conditions.map(condition => (
                <label key={condition} className="fl-capability__condition">
                  <input type="checkbox" checked={(selected[cap] ?? []).includes(condition)} onChange={e => setSelected(prev => {
                    const current = prev[cap] ?? []
                    return { ...prev, [cap]: e.target.checked ? [...current, condition] : current.filter(c => c !== condition) }
                  })} />
                  {condition}
                </label>
              ))}
            </div>
          )
        })}
      </fieldset>
    </Modal>
  )
}
