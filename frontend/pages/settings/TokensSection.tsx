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
import { formatDate, formatRelativeTime } from '../../lib/utils.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Badge, Button, confirm, CopyButton, EmptyState, Field, MenuButton, Modal, Segmented } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'

type Resource = typeof TOKEN_RESOURCES[number]
type Access = 'none' | 'read' | 'write'

// What each permission covers, as the server checks it. The summary shows beside the name; the details,
// what Read and Write allow, show under it.
const RESOURCES: Record<Resource, { label: () => string; summary: () => string; details: () => string }> = {
  docs: { label: () => msg('Pages'), summary: () => msg('Pages, templates and live editing'),
    details: () => msg('Read: open pages and their Markdown, and list recent and trashed pages. Write: create, edit, move, trash and restore pages, and edit live.') },
  spaces: { label: () => msg('Spaces'), summary: () => msg('Spaces and their page trees'),
    details: () => msg('Read: list spaces and their pages. Write: create, rename and delete spaces.') },
  comments: { label: () => msg('Comments'), summary: () => msg('Comment threads and replies'),
    details: () => msg('Read: list threads. Write: comment, reply, resolve, and edit or delete your messages.') },
  versions: { label: () => msg('Versions'), summary: () => msg('Version history'),
    details: () => msg('Read: list versions and compare them. Write: save and restore versions.') },
  shares: { label: () => msg('Sharing'), summary: () => msg('People, invitations, links and publishing'),
    details: () => msg('Read: see who a page is shared with, its links and invitations. Write: share, invite, create and revoke links, and publish.') },
  attachments: { label: () => msg('Files'), summary: () => msg('Files and images on pages'),
    details: () => msg('Read: download files from pages you can read. Write: upload and remove them.') },
  ai: { label: () => msg('AI'), summary: () => msg('Ask AI settings and conversations'),
    details: () => msg('Read: the AI setup and your saved conversations. Write: save and delete conversations.') },
  notifications: { label: () => msg('Notifications'), summary: () => msg('Your inbox and desktop alerts'),
    details: () => msg('Read: list notifications and unread counts. Write: mark them read, delete them, and change notification settings.') },
  favorites: { label: () => msg('Favorites'), summary: () => msg('Favorites and sidebar pins'),
    details: () => msg('Read: list them. Write: add and remove them.') },
  settings: { label: () => msg('Settings'), summary: () => msg('Your preferences'),
    details: () => msg('Read: see your theme, language and editor preferences. Write: change them.') },
  access: { label: () => msg('Access control'), summary: () => msg('Users, groups, roles, organizations and the audit log'),
    details: () => msg('Read: see them, as far as your roles allow. Write: change them, and rebuild the search index.') },
}

const EXPIRATIONS = ['7', '30', '60', '90', 'custom', 'never'] as const
type Expiration = typeof EXPIRATIONS[number]
const MAX_DAYS = 365
const DAY_MS = 86_400_000
const localDay = (time: number) => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

/** Days until the end of the chosen day, as the API takes them; null for never. */
function expiryDays(choice: Expiration, day: string): number | null | undefined {
  if (choice === 'never') return null
  if (choice !== 'custom') return Number(choice)
  if (!day) return undefined
  const end = new Date(`${day}T23:59:59`).getTime()
  return Math.min(MAX_DAYS, Math.max(1, Math.ceil((end - Date.now()) / DAY_MS)))
}

const mcpUrl = () => `${window.location.origin}${withBase('/mcp')}`

export function TokensSection() {
  const { canGlobal } = useSession()
  const tokens = useResource<{ tokens: TokenSummary[] }>(TOKENS_PATH)
  const [dialog, setDialog] = useState<TokenSummary | 'new' | null>(null)
  const [secret, setSecret] = useState<{ value: string; regenerated: boolean } | null>(null)
  const canWrite = canGlobal('token.write')
  const [now] = useState(() => Date.now())

  const rotate = async (tok: TokenSummary) => {
    if (!await confirm({
      title: msg('Regenerate {name}?', { name: tok.name }),
      message: msg('It gets a new secret and keeps its permissions and expiration. The current secret stops working at once: anything using it will need the new one.'),
      confirmLabel: msg('Regenerate token'),
    })) return
    try {
      const res = await api<CreatedTokenResponse>(tokenRegeneratePath(tok.id), { method: 'POST' })
      setSecret({ value: res.secret, regenerated: true })
      tokens.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Could not regenerate token'))
    }
  }
  const revoke = async (tok: TokenSummary) => {
    if (!await confirm({
      title: msg('Revoke {name}?', { name: tok.name }),
      message: msg('Anything using it stops working at once. This can’t be undone.'),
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
        <Link to="/help/api">{msg('API and MCP docs')}</Link>
      </>}
      actions={canWrite && <Button size="sm" variant="primary" icon="plus" onClick={() => setDialog('new')}>{msg('New token')}</Button>}
    >
      <Loaded error={tokens.error} loading={!tokens.data} retry={tokens.reload}>{() => !tokens.data!.tokens.length
        ? <EmptyState icon="key" title={msg('No personal access tokens yet')}
          description={msg('Create a token to connect a script or an AI coding agent to Folio.')} />
        : (
          <ul className="fl-tokens">
            {tokens.data!.tokens.map(tok => {
              const expired = tok.expiresAt !== null && Date.parse(tok.expiresAt) <= now
              const granted = TOKEN_RESOURCES.filter(r => tok.permissions[r])
              return (
                <li key={tok.id} className={expired ? 'is-expired' : undefined}>
                  <div className="fl-tokens__main">
                    <div className="fl-row fl-row--wrap">
                      <strong>{tok.name}</strong>
                      <code className="fl-faint">{tok.prefix}…</code>
                      {expired && <Badge tone="danger">{msg('Expired')}</Badge>}
                    </div>
                    {tok.description && <p className="fl-muted fl-small">{tok.description}</p>}
                    <div className="fl-badges fl-badges--wrap">
                      {granted.length === 0 && <Badge>{msg('Only who it belongs to')}</Badge>}
                      {granted.map(r => (
                        <Badge key={r} tone={tok.permissions[r] === 'write' ? 'accent' : 'neutral'}>
                          {RESOURCES[r].label()}{tok.permissions[r] === 'write' ? ` · ${msg('Write')}` : ''}
                        </Badge>
                      ))}
                    </div>
                    <p className="fl-faint fl-small">
                      {[
                        tok.lastUsedAt ? msg('Last used {ago}', { ago: formatRelativeTime(tok.lastUsedAt) }) : msg('Never used'),
                        tok.expiresAt
                          ? (expired ? msg('Expired {date}', { date: formatDate(tok.expiresAt) }) : msg('Expires {date}', { date: formatDate(tok.expiresAt) }))
                          : msg('No expiration'),
                        msg('Created {date}', { date: formatDate(tok.createdAt) }),
                      ].join(' · ')}
                    </p>
                  </div>
                  {canWrite && (
                    <div className="fl-tokens__actions">
                      <Button size="sm" variant="ghost" onClick={() => setDialog(tok)}>{msg('Edit')}</Button>
                      <MenuButton size="sm" label={msg('Actions for {name}', { name: tok.name })} actionKey={`token:${tok.id}`} entries={[
                        { kind: 'item', id: 'rotate', icon: 'refresh', label: msg('Regenerate'), onSelect: () => rotate(tok) },
                        { kind: 'sep', id: 'sep' },
                        { kind: 'item', id: 'revoke', icon: 'trash', label: msg('Revoke'), danger: true, onSelect: () => revoke(tok) },
                      ]} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}</Loaded>

      <p className="fl-muted fl-small">{msg('Anyone who has a token can do what it allows, as you. Keep it secret, give it as little as works, and revoke tokens you no longer use.')}</p>

      <div className="fl-token-guides">
        <section className="fl-card">
          <h3>{msg('Connect an AI assistant')}</h3>
          <p className="fl-muted fl-small">{msg('Folio is an MCP server. An assistant with one of your tokens searches, reads and edits pages as you, as far as the token allows.')}</p>
          <ol className="fl-token-guides__steps">
            <li>{msg('Create a token for the assistant. One token per assistant lets you revoke one without the others.')}</li>
            <li>{msg('Add Folio to the assistant, with the token in place of flpat_…:')}<McpSnippets token="flpat_…" /></li>
            <li>{msg('Ask it in your own words, for example: “Find our onboarding guide and list what a new engineer does in week one.”')}</li>
          </ol>
        </section>
        <section className="fl-card">
          <h3>{msg('In a script')}</h3>
          <p className="fl-muted fl-small">{msg('Send the token in each request’s Authorization header. Requests without one are a signed-out visitor’s.')}</p>
          <ScriptExample token="flpat_…" />
          <h3>{msg('Coding agents')}</h3>
          <p className="fl-muted fl-small">
            {msg('A coding agent can build and test plugins by itself with a token, Folio Help as Markdown at /llms.txt, and the plugin test script.')}{' '}
            <Link to="/help/plugins/agents">{msg('Developing plugins with AI agents')}</Link>
          </p>
        </section>
      </div>

      {dialog && <TokenDialog token={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} onSaved={created => {
        setDialog(null)
        if (created) setSecret({ value: created, regenerated: false })
        tokens.reload()
      }} />}
      {secret && <Modal open onClose={() => setSecret(null)} title={secret.regenerated ? msg('Your regenerated token') : msg('Your new token')} wide
        footer={<Button variant="primary" onClick={() => setSecret(null)}>{msg('Done')}</Button>}>
        <Alert tone="warning">{msg('Copy it now: you won’t be able to see it again.')}</Alert>
        <div className="fl-secret">
          <code>{secret.value}</code>
          <CopyButton value={secret.value} label={msg('Copy token')} />
        </div>
        <p className="fl-small">{msg('Add it to an AI assistant:')}</p>
        <McpSnippets token={secret.value} />
        <p className="fl-small">{msg('Or send it from a script:')}</p>
        <ScriptExample token={secret.value} />
      </Modal>}
    </PageSection>
  )
}

function Snippet({ label, code }: { label: string; code: string }) {
  return (
    <div>
      <div className="fl-between"><span className="fl-faint fl-small">{label}</span><CopyButton value={code} label={msg('Copy')} /></div>
      <pre className="fl-md__pre"><code>{code}</code></pre>
    </div>
  )
}

function McpSnippets({ token }: { token: string }) {
  const url = mcpUrl()
  const cli = `claude mcp add --transport http folio ${url} --header "Authorization: Bearer ${token}"`
  const json = JSON.stringify({ mcpServers: { folio: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)
  return (
    <div className="fl-mcp-snippets">
      <Snippet label={msg('Claude Code, in a terminal')} code={cli} />
      <Snippet label={msg('Other assistants: in their MCP settings (mcpServers)')} code={json} />
    </div>
  )
}

function ScriptExample({ token }: { token: string }) {
  const site = `${window.location.origin}${withBase('')}`
  return <Snippet label={msg('Your five most recent pages, with curl')}
    code={`curl -H "Authorization: Bearer ${token}" "${site}/api/docs?view=recent&limit=5"`} />
}

function TokenDialog({ token, onClose, onSaved }: { token: TokenSummary | null; onClose: () => void; onSaved: (secret?: string) => void }) {
  const [name, setName] = useState(token?.name ?? '')
  const [description, setDescription] = useState(token?.description ?? '')
  const [expiration, setExpiration] = useState<Expiration>('30')
  const [customDay, setCustomDay] = useState('')
  const [permissions, setPermissions] = useState<TokenPermissions>(token ? { ...token.permissions } : {})
  const [error, setError] = useState<string | null>(null)
  // The dialog's notion of now, for the date limits and the expiry preview.
  const [now] = useState(() => Date.now())
  const days = expiryDays(expiration, customDay)
  const granted = TOKEN_RESOURCES.filter(r => permissions[r]).length
  const setAll = (access: Access) => setPermissions(access === 'none' ? {} : Object.fromEntries(TOKEN_RESOURCES.map(r => [r, access])))
  // The level every permission shares, or null while they differ.
  const levels = new Set(TOKEN_RESOURCES.map(r => permissions[r] ?? 'none'))
  const shared = levels.size === 1 ? [...levels][0]! : null

  const save = async () => {
    if (!name.trim() || (!token && days === undefined)) return
    setError(null)
    try {
      if (token) {
        await api(tokenPath(token.id), { method: 'PATCH', body: { name: name.trim(), description: description.trim() || null, permissions } })
        notify.success(msg('Token updated'))
        onSaved()
      } else {
        const res = await api<CreatedTokenResponse>(TOKENS_PATH, {
          method: 'POST',
          body: { name: name.trim(), ...(description.trim() && { description: description.trim() }), permissions, expiresInDays: days },
        })
        onSaved(res.secret)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : token ? msg('Could not update token.') : msg('Failed to create token.'))
    }
  }

  return (
    <Modal open onClose={onClose} title={token ? msg('Edit {name}', { name: token.name }) : msg('New personal access token')} wide footer={<>
      <Button onClick={onClose}>{msg('Cancel')}</Button>
      <Button variant="primary" icon={token ? undefined : 'key'} disabled={!name.trim() || (!token && days === undefined)}
        actionKey={`token:${token?.id ?? 'new'}`} onClick={save}>
        {token ? msg('Save') : msg('Generate token')}</Button>
    </>}>
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label={msg('Token name')}>
        <input className="fl-input" autoFocus maxLength={100} placeholder={msg('For example: Claude Code on my laptop')} value={name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label={msg('Description')}>
        <input className="fl-input" maxLength={300} placeholder={msg('What is it for, and where is it used?')} value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      {token ? (
        <p className="fl-muted fl-small">{token.expiresAt ? msg('Expires {date}', { date: formatDate(token.expiresAt) }) : msg('No expiration')}</p>
      ) : (
        <Field label={msg('Expiration')} hint={typeof days === 'number' ? msg('The token will expire on {date}.', { date: formatDate(new Date(now + days * DAY_MS).toISOString()) }) : undefined}>
          <div className="fl-row fl-row--wrap">
            <select className="fl-select" value={expiration} onChange={e => setExpiration(e.target.value as Expiration)}>
              {EXPIRATIONS.map(choice => (
                <option key={choice} value={choice}>
                  {choice === 'custom' ? msg('Custom…') : choice === 'never' ? msg('No expiration') : msg('{count, plural, one {# day} other {# days}}', { count: Number(choice) })}
                </option>
              ))}
            </select>
            {expiration === 'custom' && (
              <input className="fl-input" type="date" aria-label={msg('Expiration date')} min={localDay(now + DAY_MS)} max={localDay(now + (MAX_DAYS - 1) * DAY_MS)}
                value={customDay} onChange={e => setCustomDay(e.target.value)} />
            )}
          </div>
        </Field>
      )}
      {!token && expiration === 'never' && (
        <Alert tone="warning">{msg('A token that never expires works for anyone who gets hold of it, until you revoke it. Choose a date if you can.')}</Alert>
      )}
      <fieldset className="fl-token-perms">
        <legend>{msg('Permissions')}</legend>
        <span className="fl-faint fl-small">{msg('{granted} of {total} granted. Every token can check who it belongs to; everything else needs a permission below.', { granted, total: TOKEN_RESOURCES.length })}</span>
        <div className="fl-token-perms__row fl-token-perms__row--all">
          <div>
            <strong>{msg('All permissions')}</strong>
            <span className="fl-muted fl-small">{shared ? msg('Sets every permission below at once.') : msg('Mixed. Choose one to set every permission below.')}</span>
          </div>
          <Segmented<Access> ariaLabel={msg('All permissions')} value={shared} onChange={setAll}
            options={[{ value: 'none', label: msg('None') }, { value: 'read', label: msg('Read') }, { value: 'write', label: msg('Write') }]} />
        </div>
        {TOKEN_RESOURCES.map(resource => (
          <div key={resource} className="fl-token-perms__row">
            <div>
              <strong>{RESOURCES[resource].label()}</strong>
              <span className="fl-muted fl-small">{RESOURCES[resource].summary()}</span>
              {permissions[resource] && <span className="fl-faint fl-small">{RESOURCES[resource].details()}</span>}
            </div>
            <Segmented<Access> ariaLabel={RESOURCES[resource].label()} value={permissions[resource] ?? 'none'}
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
