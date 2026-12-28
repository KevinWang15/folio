import { msg } from '../../i18n/messages.ts'
import { useState } from 'react'
import { EXPLAIN_PATH, ORG_PATH, type ExplainResponse, type OrgTreeView, type PersonLookupItem } from '#shared/access.ts'
import { ALL_CAPABILITIES, scopeOf, type BindingScope, type Capability } from '#shared/capabilities.ts'
import { api, ApiError } from '../../api.ts'
import { useResource } from '../../lib/useResource.ts'
import { Alert, Badge, Button, Field } from '../../ui/index.ts'
import { useWorkspace } from '../../workspace/WorkspaceProvider.tsx'
import { PageSection } from '../../workspace/Sections.tsx'
import { SCOPE_LABELS } from './labels.ts'
import { DocumentPicker, SubjectPicker } from './shared.tsx'

const SCOPES = ['global', 'organization', 'space', 'document'] as const

export function PolicySection() {
  const { spaces } = useWorkspace()
  const org = useResource<OrgTreeView>(ORG_PATH)
  const [anonymous, setAnonymous] = useState(false)
  const [person, setPerson] = useState<PersonLookupItem | null>(null)
  const [capability, setCapability] = useState<Capability>('doc.write')
  const [target, setTarget] = useState('')
  const [result, setResult] = useState<ExplainResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The capability's scope decides what kind of target it is checked on.
  const kind = scopeOf(capability)
  const tree = org.data
  const targetId = kind === 'organization' ? target || tree?.rootId || ''
    : kind === 'space' ? target || spaces[0]?.id || '' : target

  const describe = (scope: BindingScope) => {
    if (scope.kind === 'global') return msg('Whole workspace')
    if (scope.kind === 'organization') {
      const node = tree?.nodes.find(n => n.id === scope.nodeId)
      return `${node ? node.path.join(' / ') : scope.nodeId} (${scope.reach})`
    }
    if (scope.kind === 'space') return spaces.find(s => s.id === scope.spaceId)?.name ?? scope.spaceId
    return `${scope.documentId.slice(0, 8)}… (${scope.reach ?? 'self'})`
  }

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const params = new URLSearchParams({ capability, kind })
      if (!anonymous && person) params.set('userId', person.id)
      if (kind !== 'global' && targetId) params.set('targetId', targetId)
      setResult(await api<ExplainResponse>(`${EXPLAIN_PATH}?${params}`))
    } catch (err) {
      setResult(null)
      setError(err instanceof ApiError ? err.message : msg('Explain failed.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <PageSection title={msg('Policy explainer')}
      description={msg('Test whether a principal holds a specific capability on a target and inspect the exact binding chain.')}>
      <div className="fl-card fl-policy">
        {error && <Alert tone="danger">{error}</Alert>}
        <label className="fl-check">
          <input type="checkbox" checked={anonymous} onChange={e => setAnonymous(e.target.checked)} />
          {msg('Check a visitor who is not signed in')}
        </label>
        {!anonymous && <SubjectPicker label={msg('Person')} kinds={['user']} value={person} onChange={setPerson} />}
        <div className="fl-grid-2">
          <Field label={msg('Capability')}>
            <select className="fl-select" value={capability} onChange={e => { setCapability(e.target.value as Capability); setTarget(''); setResult(null) }}>
              {SCOPES.map(scope => <optgroup key={scope} label={SCOPE_LABELS[scope]}>
                {ALL_CAPABILITIES.filter(cap => scopeOf(cap) === scope).map(cap => <option key={cap} value={cap}>{cap}</option>)}
              </optgroup>)}
            </select>
          </Field>
          {kind === 'organization' && tree && <Field label={msg('Organization')}>
            <select className="fl-select" value={targetId} onChange={e => setTarget(e.target.value)}>
              {tree.nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
            </select>
          </Field>}
          {kind === 'space' && <Field label={msg('Space')}>
            <select className="fl-select" value={targetId} onChange={e => setTarget(e.target.value)}>
              {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>}
        </div>
        {kind === 'document' && <DocumentPicker value={target} onChange={setTarget} label={msg('Target document')} />}
        <div>
          <Button variant="primary" icon="shield" busy={busy} disabled={(!anonymous && !person) || (kind === 'document' && !target)} onClick={run}>
            {msg('Explain decision')}</Button>
        </div>
        {result && (
          <div className="fl-policy__result">
            <div className="fl-row fl-row--wrap">
              <Badge tone={result.allowed ? 'success' : 'danger'}>{result.allowed ? msg('Allowed') : msg('Denied')}</Badge>
              {result.conditional && <Badge tone="warning">{msg('Requires a matching owner or manager')}</Badge>}
              <code>{result.capability}</code>
            </div>
            {!result.grants.length ? <p className="fl-muted fl-small">{msg('No matching role bindings grant this capability on the target.')}</p> : (
              <ul>
                {result.grants.map(g => (
                  <li key={g.bindingId} className="fl-small">
                    <strong>{g.roleName}</strong> {msg('via')}{' '}
                    <code>{g.via.type === 'group' ? `group:${g.via.name}` : g.via.type}</code>{' '}
                    · <Badge>{describe(g.scope)}</Badge>
                    {g.conditions.length > 0 && ` [conditions: ${g.conditions.map(c => c.type).join(', ')}]`}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </PageSection>
  )
}
