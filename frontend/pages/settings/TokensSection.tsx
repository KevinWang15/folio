import { msg } from '../../i18n/messages.ts'
import { Link } from 'react-router'
import { useState } from 'react'
import {
  TOKEN_RESOURCES,
  TOKENS_PATH,
  tokenPath,
  tokenRegeneratePath,
  type CreatedTokenResponse,
  type TokenPermissions,
  type TokenSummary,
} from '#shared/tokens.ts'
import { api, ApiError } from '../../api.ts'
import { withBase } from '../../lib/base.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { formatDateTime, formatRelativeTime } from '../../lib/utils.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Badge, Button, confirm, CopyButton, EmptyState, Field, MenuButton, Modal, Segmented } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'

type Resource = typeof TOKEN_RESOURCES[number]
type Access = 'none' | 'read' | 'write'

const RESOURCE_LABELS: Record<Resource, string> = {
  get docs() { return msg('Documents') },
  get spaces() { return msg('Spaces') },
  get comments() { return msg('Comments') },
  get versions() { return msg('Versions') },
  get shares() { return msg('Sharing') },
  get attachments() { return msg('Files') },
  get ai() { return msg('AI') },
  get notifications() { return msg('Notifications') },
  get favorites() { return msg('Favorites') },
  get settings() { return msg('Settings') },
  get access() { return msg('Access control') },
}

const mcpUrl = () => `${window.location.origin}${withBase('/mcp')}`

export function TokensSection() {
  const { canGlobal } = useSession()
  const tokens = useResource<{ tokens: TokenSummary[] }>(TOKENS_PATH)
  const [dialog, setDialog] = useState<TokenSummary | 'new' | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const canWrite = canGlobal('token.write')

  const rotate = async (tok: TokenSummary) => {
    if (!await confirm({
      title: msg('Regenerate token'),
      message: msg('Rotate secret for "{name}"? Any integration using the old secret will stop working immediately.', { name: tok.name }),
      confirmLabel: msg('Regenerate'),
    })) return
    try {
      const res = await api<CreatedTokenResponse>(tokenRegeneratePath(tok.id), { method: 'POST' })
      setSecret(res.secret)
      tokens.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Could not regenerate token'))
    }
  }
  const revoke = async (tok: TokenSummary) => {
    if (!await confirm({
      title: msg('Revoke token'),
      message: msg('Permanently revoke personal access token "{name}"?', { name: tok.name }),
      confirmLabel: msg('Revoke'), tone: 'danger',
    })) return
    try {
      await api(tokenPath(tok.id), { method: 'DELETE' })
      notify.success(msg('Token revoked'))
      tokens.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Revoke failed'))
    }
  }

  return (
    <PageSection
      title={msg('Access tokens')}
      description={<>
        {msg('A personal access token acts as you, with only the permissions you give it, for scripts, MCP clients and coding agents.')}{' '}
        <Link to="/help/api">{msg('API and MCP docs')}</Link> · <Link to="/help/plugins/agents">{msg('Building plugins with AI agents')}</Link>
        <br />{msg('MCP endpoint:')} <code>{mcpUrl()}</code>
      </>}
      actions={canWrite && <Button size="sm" variant="primary" icon="plus" onClick={() => setDialog('new')}>{msg('New token')}</Button>}
    >
      <Loaded error={tokens.error} loading={!tokens.data} retry={tokens.reload}>{() => !tokens.data!.tokens.length
        ? <EmptyState icon="key" title={msg('No personal access tokens issued.')}
          description={msg('Create a token to connect a script or an AI coding agent to Folio.')} />
        : (
          <div className="fl-table-wrap">
            <table className="fl-table">
              <thead>
                <tr>
                  <th>{msg('Name')}</th>
                  <th>{msg('Permissions')}</th>
                  <th>{msg('Last used')}</th>
                  <th>{msg('Expires')}</th>
                  {canWrite && <th className="fl-table__actions"><span className="fl-sr-only">{msg('Actions')}</span></th>}
                </tr>
              </thead>
              <tbody>
                {tokens.data!.tokens.map(tok => (
                  <tr key={tok.id}>
                    <td>
                      <strong>{tok.name}</strong> <code className="fl-faint">{tok.prefix}…</code>
                      {tok.description && <div className="fl-faint fl-small">{tok.description}</div>}
                    </td>
                    <td>
                      <div className="fl-badges fl-badges--wrap">
                        {TOKEN_RESOURCES.filter(r => tok.permissions[r]).map(r => (
                          <Badge key={r} tone={tok.permissions[r] === 'write' ? 'accent' : 'neutral'}>
                            {RESOURCE_LABELS[r]}{tok.permissions[r] === 'write' ? ' · ' + msg('Write') : ''}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="fl-small fl-muted">{tok.lastUsedAt ? formatRelativeTime(tok.lastUsedAt) : msg('Never')}</td>
                    <td className="fl-small">{tok.expiresAt ? formatDateTime(tok.expiresAt) : msg('Never')}</td>
                    {canWrite && <td className="fl-table__actions">
                      <div className="fl-sections__row-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDialog(tok)}>{msg('Edit')}</Button>
                        <MenuButton size="sm" label={msg('Actions for {name}', { name: tok.name })} actionKey={`token:${tok.id}`} entries={[
                          { kind: 'item', id: 'rotate', icon: 'refresh', label: msg('Rotate'), onSelect: () => rotate(tok) },
                          { kind: 'sep', id: 'sep' },
                          { kind: 'item', id: 'revoke', icon: 'trash', label: msg('Revoke'), danger: true, onSelect: () => revoke(tok) },
                        ]} />
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}</Loaded>

      <details className="fl-card fl-mcp-help">
        <summary>{msg('Connect MCP client (Claude Code, Codex, Cursor)')}</summary>
        <McpSnippets token="<YOUR_FOLIO_PAT>" />
      </details>

      {dialog && <TokenDialog token={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} onSaved={created => {
        setDialog(null)
        if (created) setSecret(created)
        tokens.reload()
      }} />}
      {secret && <Modal open onClose={() => setSecret(null)} title={msg('Copy your new token')} wide
        footer={<Button variant="primary" onClick={() => setSecret(null)}>{msg('Done')}</Button>}>
        <Alert tone="warning">{msg('Copy your token secret now (it will not be shown again):')}</Alert>
        <div className="fl-secret">
          <code>{secret}</code>
          <CopyButton value={secret} label={msg('Copy secret')} />
        </div>
        <McpSnippets token={secret} />
      </Modal>}
    </PageSection>
  )
}

function McpSnippets({ token }: { token: string }) {
  const url = mcpUrl()
  const cli = `claude mcp add --transport http folio ${url} --header "Authorization: Bearer ${token}"`
  const json = JSON.stringify({ mcpServers: { folio: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)
  return (
    <div className="fl-mcp-snippets">
      <div>
        <div className="fl-between"><span className="fl-faint fl-small">{msg('CLI command')}</span><CopyButton value={cli} label={msg('Copy CLI')} /></div>
        <pre className="fl-md__pre"><code>{cli}</code></pre>
      </div>
      <div>
        <div className="fl-between"><span className="fl-faint fl-small">mcpServers JSON</span><CopyButton value={json} label={msg('Copy JSON')} /></div>
        <pre className="fl-md__pre"><code>{json}</code></pre>
      </div>
    </div>
  )
}

function TokenDialog({ token, onClose, onSaved }: { token: TokenSummary | null; onClose: () => void; onSaved: (secret?: string) => void }) {
  const [name, setName] = useState(token?.name ?? '')
  const [description, setDescription] = useState(token?.description ?? '')
  const [expiry, setExpiry] = useState<'7' | '30' | '90' | '365' | 'never'>('90')
  const [permissions, setPermissions] = useState<TokenPermissions>(token ? { ...token.permissions }
    : { docs: 'write', spaces: 'read', comments: 'write', versions: 'write' })
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    if (!name.trim()) return
    if (!Object.keys(permissions).length) {
      setError(msg('Select at least one resource permission.'))
      return
    }
    setError(null)
    try {
      if (token) {
        await api(tokenPath(token.id), { method: 'PATCH', body: { name: name.trim(), description: description.trim() || null, permissions } })
        notify.success(msg('Token updated'))
        onSaved()
      } else {
        const res = await api<CreatedTokenResponse>(TOKENS_PATH, {
          method: 'POST',
          body: {
            name: name.trim(),
            ...(description.trim() && { description: description.trim() }),
            permissions,
            expiresInDays: expiry === 'never' ? null : Number(expiry),
          },
        })
        onSaved(res.secret)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : token ? msg('Could not update token.') : msg('Failed to create token.'))
    }
  }

  return (
    <Modal open onClose={onClose} title={token ? msg('Edit token: {name}', { name: token.name }) : msg('New token')} wide footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" icon={token ? undefined : 'key'} disabled={!name.trim()} actionKey={`token:${token?.id ?? 'new'}`} onClick={save}>
        {token ? msg('Save changes') : msg('Generate')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="fl-grid-2">
        <Field label={msg('Token label')}>
          <input className="fl-input" autoFocus placeholder={msg('e.g. Coding Agent MCP')} value={name} onChange={e => setName(e.target.value)} />
        </Field>
        {!token && <Field label={msg('Expires')}>
          <select className="fl-select" value={expiry} onChange={e => setExpiry(e.target.value as typeof expiry)}>
            <option value="7">{msg('7 days')}</option>
            <option value="30">{msg('30 days')}</option>
            <option value="90">{msg('90 days')}</option>
            <option value="365">{msg('1 year')}</option>
            <option value="never">{msg('Never')}</option>
          </select>
        </Field>}
      </div>
      <Field label={msg('Description (optional)')}>
        <input className="fl-input" placeholder={msg('What uses this token?')} value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      <fieldset className="fl-token-perms">
        <legend>{msg('Permissions')}</legend>
        {TOKEN_RESOURCES.map(resource => (
          <div key={resource} className="fl-token-perms__row">
            <span>{RESOURCE_LABELS[resource]}</span>
            <Segmented<Access> ariaLabel={RESOURCE_LABELS[resource]} value={permissions[resource] ?? 'none'}
              onChange={access => setPermissions(prev => {
                const next = { ...prev }
                if (access === 'none') delete next[resource]
                else next[resource] = access
                return next
              })}
              options={[{ value: 'none', label: msg('None') }, { value: 'read', label: msg('Read') }, { value: 'write', label: msg('Write') }]} />
          </div>
        ))}
      </fieldset>
    </Modal>
  )
}
