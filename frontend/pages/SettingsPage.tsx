import { msg } from '../i18n/messages.ts'
import { LanguageSelect } from '../i18n/LanguageSelect.tsx'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { CHANGE_PASSWORD_PATH, PASSWORD_LOGIN_LIMITS } from '#shared/session.ts'
import {
  TOKEN_RESOURCES,
  TOKENS_PATH,
  tokenPath,
  tokenRegeneratePath,
  type CreatedTokenResponse,
  type TokenPermissions,
  type TokenSummary,
} from '#shared/tokens.ts'
import { api, ApiError } from '../api.ts'
import { syncPreferences } from '../lib/preferences.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { useAiKeyStore } from '../assistant/keyStore.ts'
import { AvatarUploadDialog } from '../components/AvatarUploadDialog.tsx'
import { DesktopPushControl } from '../notifications/DesktopPushControl.tsx'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { formatDateTime, formatRelativeTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Alert, Avatar, Badge, Button, confirm, CopyButton, Field, LoadingStatus, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function SettingsPage() {
  const { session, refresh, canGlobal } = useSession()
  const askHost = useAskHost()
  const { controller: aiKeyController, state: aiKeyState } = useAiKeyStore()

  const canUseAi = canGlobal('ai.use')
  const canReadNotifications = canGlobal('notification.read')
  const canReadTokens = canGlobal('token.read')
  const canWriteTokens = canGlobal('token.write')
  const canWriteSettings = canGlobal('setting.write')
  const [avatarOpen, setAvatarOpen] = useState(false)

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwError, setPwError] = useState<string | null>(null)

  // Personal Access Tokens state
  const [tokens, setTokens] = useState<TokenSummary[] | null>(null)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [tokenName, setTokenName] = useState('')
  const [tokenDesc, setTokenDesc] = useState('')
  const [tokenExpiry, setTokenExpiry] = useState<'7' | '30' | '90' | '365' | 'never'>('90')
  const [tokenPerms, setTokenPerms] = useState<TokenPermissions>({ docs: 'write', spaces: 'read', comments: 'write', versions: 'write' })
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)

  // Edit Token modal
  const [editingToken, setEditingToken] = useState<TokenSummary | null>(null)
  const [editTokenName, setEditTokenName] = useState('')
  const [editTokenDesc, setEditTokenDesc] = useState('')
  const [editTokenPerms, setEditTokenPerms] = useState<TokenPermissions>({})
  const [editTokenError, setEditTokenError] = useState<string | null>(null)
  const [editorWidth, setEditorWidth] = useState<'normal' | 'wide'>(() => {
    try { return localStorage.getItem('folio.editorWidth') === 'wide' ? 'wide' : 'normal' } catch { return 'normal' }
  })

  const pageTitle = msg('Settings — Folio')
  useEffect(() => { document.title = pageTitle }, [pageTitle])

  useEffect(() => {
    if (canUseAi) aiKeyController.start(true)
  }, [aiKeyController, canUseAi])

  const loadTokens = useCallback(async (signal?: AbortSignal) => {
    if (!canReadTokens) return
    setTokenError(null)
    try {
      const tokRes = await api<{ tokens: TokenSummary[] }>(TOKENS_PATH, { signal })
      if (!signal?.aborted) setTokens(tokRes.tokens)
    } catch (err) {
      if (!signal?.aborted) {
        setTokenError(err instanceof ApiError ? err.message : msg('Could not load personal access tokens.'))
      }
    }
  }, [canReadTokens])

  useEffect(() => {
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void loadTokens(abort.signal) })
    return () => abort.abort()
  }, [loadTokens])

  const { busy: pwBusy, onSubmit: submitPasswordChange } = usePendingForm(async () => {
    setPwError(null)
    if (newPassword.length < PASSWORD_LOGIN_LIMITS.passwordMin) {
      setPwError(msg('New password must be at least {passwordMin} characters.', { passwordMin: PASSWORD_LOGIN_LIMITS.passwordMin }))
      return
    }
    if (newPassword !== confirmPassword) {
      setPwError(msg('New password and confirmation do not match.'))
      return
    }
    try {
      await api(CHANGE_PASSWORD_PATH, {
        method: 'POST',
        body: { currentPassword, newPassword },
      })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      notify.success(msg('Password updated'))
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : msg('Failed to update password.'))
    }
  })

  const createToken = async () => {
    if (!tokenName.trim()) return
    if (Object.keys(tokenPerms).length === 0) {
      setTokenError(msg('Select at least one resource permission for the token.'))
      return
    }
    setTokenError(null)
    try {
      const res = await api<CreatedTokenResponse>(TOKENS_PATH, {
        method: 'POST',
        body: {
          name: tokenName.trim(),
          ...(tokenDesc.trim() && { description: tokenDesc.trim() }),
          permissions: tokenPerms,
          expiresInDays: tokenExpiry === 'never' ? null : Number(tokenExpiry),
        },
      })
      setCreatedSecret(res.secret)
      setTokenName('')
      setTokenDesc('')
      notify.success(msg('Personal access token created'))
      await loadTokens()
    } catch (err) {
      setTokenError(err instanceof ApiError ? err.message : msg('Failed to create token.'))
    }
  }

  const saveTokenEdit = async () => {
    if (!editingToken || !editTokenName.trim()) return
    if (Object.keys(editTokenPerms).length === 0) {
      setEditTokenError(msg('Select at least one resource permission.'))
      return
    }
    setEditTokenError(null)
    try {
      await api(tokenPath(editingToken.id), {
        method: 'PATCH',
        body: {
          name: editTokenName.trim(),
          description: editTokenDesc.trim() || null,
          permissions: editTokenPerms,
        },
      })
      setEditingToken(null)
      notify.success(msg('Token updated'))
      await loadTokens()
    } catch (err) {
      setEditTokenError(err instanceof ApiError ? err.message : msg('Could not update token.'))
    }
  }

  return (
    <AppFrame topbarLeft={<strong>{msg('Settings')}</strong>}>
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 840 }}>
          {/* Profile & Avatar */}
          {session?.user && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2>{msg('Profile')}</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="fl-avatar-trigger"
                  disabled={!canWriteSettings}
                  onClick={() => setAvatarOpen(true)}
                  title={canWriteSettings ? msg('Change profile avatar') : session.user.name}
                  aria-label={msg('Change profile avatar')}
                >
                  <Avatar name={session.user.name} src={session.user.avatar} size={56} />
                  {canWriteSettings && (
                    <span className="fl-avatar-trigger__badge" aria-hidden="true">
                      <span style={{ fontSize: 11 }}>{msg('Edit')}</span>
                    </span>
                  )}
                </button>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <div style={{ fontWeight: 620, fontSize: '1rem' }}>{session.user.name}</div>
                  <div className="fl-muted fl-small">
                    @{session.user.username}{session.user.email ? ` · ${session.user.email}` : ''}
                  </div>
                </div>
                {canWriteSettings && (
                  <Button size="sm" icon="camera" onClick={() => setAvatarOpen(true)}>
                    {session.user.avatar ? msg('Change Avatar') : msg('Upload Avatar')}
                  </Button>
                )}
              </div>
              <AvatarUploadDialog
                open={avatarOpen}
                onClose={() => setAvatarOpen(false)}
                currentAvatar={session.user.avatar}
                onSaved={() => { void refresh() }}
              />
            </section>
          )}

          {/* Appearance */}
          <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <h2>{msg('Appearance')}</h2>
            <div className="fl-appearance__group">
              <span className="fl-appearance__label">{msg('Language')}</span>
              <LanguageSelect />
            </div>
            <div className="fl-appearance__group" style={{ maxWidth: 320 }}>
              <div className="fl-appearance__head">
                <span className="fl-appearance__label">{msg('Document Canvas Width')}</span>
              </div>
              <div className="fl-theme-seg" role="radiogroup" aria-label={msg('Document canvas width')}>
                {(['normal', 'wide'] as const).map(w => (
                  <ActionButton
                    actionKey="editor-width"
                    key={w}
                    type="button"
                    role="radio"
                    aria-checked={editorWidth === w}
                    className="fl-theme-seg__btn"
                    onClick={() => {
                      if (editorWidth === w) return
                      setEditorWidth(w)
                      try { localStorage.setItem('folio.editorWidth', w) } catch { /* ignore */ }
                      return syncPreferences({ editorWidth: w })
                    }}
                  >
                    {w === 'normal' ? msg('Standard') : msg('Wide')}
                  </ActionButton>
                ))}
              </div>
            </div>
          </section>

          {/* Notifications & Browser Web Push */}
          {canReadNotifications && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <h2>{msg('Notifications')}</h2>
                <Link to="/notifications" className="fl-small" style={{ fontWeight: 540 }}>
                  {msg('Open inbox →')}</Link>
              </div>
              <DesktopPushControl variant="card" />
            </section>
          )}

          {/* Browser-Direct AI Connection */}
          {canUseAi && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h2>{msg('AI Assistant & Inline Copilot')}</h2>
                  <p className="fl-muted fl-small" style={{ marginTop: 2 }}>
                    {msg('Your browser connects directly to your configured OpenAI-compatible provider or gateway. Folio never proxies LLM calls.')}</p>
                </div>
                <Badge
                  className="fl-shrink-0"
                  tone={aiKeyState.status === 'ready' ? 'success' : aiKeyState.status === 'failed' ? 'danger' : 'neutral'}
                >
                  {aiKeyState.status === 'ready'
                    ? msg('Connected')
                    : aiKeyState.status === 'loading'
                      ? msg('Checking…')
                      : aiKeyState.status === 'failed'
                        ? msg('Needs attention')
                        : msg('Not configured')}
                </Badge>
              </div>

              {aiKeyState.status === 'ready' && (
                <div className="fl-small" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div><strong>{msg('Endpoint:')}</strong> <code>{aiKeyState.key.baseUrl}</code></div>
                  <div><strong>{msg('Model:')}</strong> <code>{aiKeyState.key.model}</code></div>
                  <div className="fl-faint">{msg('Updated')} {formatRelativeTime(aiKeyState.key.updatedAt)}</div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="primary" icon="sparkles" onClick={() => askHost.openFloating({ page: 'settings' })}>
                  {aiKeyState.status === 'ready' ? msg('Manage AI Connection') : msg('Connect AI Provider')}
                </Button>
                {aiKeyState.status === 'ready' && (
                  <Button
                    variant="danger"
                    onClick={async () => {
                      const ok = await confirm({
                        title: msg('Disconnect AI provider'),
                        message: msg('Remove your saved AI API key from Folio?'),
                        confirmLabel: msg('Disconnect'),
                        tone: 'danger',
                      })
                      if (!ok) return
                      await aiKeyController.remove()
                      notify.success(msg('AI provider disconnected'))
                    }}
                  >
                    {msg('Disconnect')}</Button>
                )}
              </div>
            </section>
          )}

          {/* Account Password */}
          {session?.user && !session.impersonator && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <h2>{msg('Account Password')}</h2>
                <p className="fl-muted fl-small">
                  {msg('Update your local sign-in password. Accounts that sign in exclusively via SSO do not require a local password.')}</p>
              </div>
              {pwError && <Alert tone="danger">{pwError}</Alert>}
              <form onSubmit={submitPasswordChange} style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 420 }}>
                <Field label={msg('Current password')}>
                  <input
                    className="fl-input"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={e => setCurrentPassword(e.target.value)}
                    required
                  />
                </Field>
                <Field label={msg('New password')} hint={msg('At least {passwordMin} characters.', { passwordMin: PASSWORD_LOGIN_LIMITS.passwordMin })}>
                  <input
                    className="fl-input"
                    type="password"
                    autoComplete="new-password"
                    minLength={PASSWORD_LOGIN_LIMITS.passwordMin}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    required
                  />
                </Field>
                <Field label={msg('Confirm new password')}>
                  <input
                    className="fl-input"
                    type="password"
                    autoComplete="new-password"
                    minLength={PASSWORD_LOGIN_LIMITS.passwordMin}
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    required
                  />
                </Field>
                <div>
                  <Button type="submit" variant="primary" busy={pwBusy}>{msg('Update Password')}</Button>
                </div>
              </form>
            </section>
          )}

          {/* Personal Access Tokens & MCP */}
          {canReadTokens && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <h2>{msg('Personal Access Tokens & MCP Server')}</h2>
                <p className="fl-muted fl-small">
                  {msg('Generate scoped')} <code>flpat_</code> {msg('tokens for REST automation or connecting AI coding agents to Folio\'s MCP endpoint at')} <code>{`${window.location.origin}${withBase('/mcp')}`}</code>.
                </p>
              </div>

              {tokenError && <Alert tone="danger">{tokenError}</Alert>}

              {canWriteTokens && (
                <>
                  <div className="fl-grid-pat">
                    <Field label={msg('Token label')}>
                      <input
                        className="fl-input"
                        placeholder={msg('e.g. Coding Agent MCP')}
                        value={tokenName}
                        onChange={e => setTokenName(e.target.value)}
                      />
                    </Field>
                    <Field label={msg('Description (optional)')}>
                      <input
                        className="fl-input"
                        placeholder={msg('What uses this token?')}
                        value={tokenDesc}
                        onChange={e => setTokenDesc(e.target.value)}
                      />
                    </Field>
                    <Field label={msg('Expires')}>
                      <select
                        className="fl-select"
                        value={tokenExpiry}
                        onChange={e => setTokenExpiry(e.target.value as typeof tokenExpiry)}
                      >
                        <option value="7">{msg('7 days')}</option>
                        <option value="30">{msg('30 days')}</option>
                        <option value="90">{msg('90 days')}</option>
                        <option value="365">{msg('1 year')}</option>
                        <option value="never">{msg('Never')}</option>
                      </select>
                    </Field>
                    <Button variant="primary" icon="key" disabled={!tokenName.trim()} actionKey="new-token" onClick={createToken}>
                      {msg('Generate')}</Button>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {TOKEN_RESOURCES.map(res => (
                      <label key={res} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.8rem' }}>
                        <span>{res}:</span>
                        <select
                          className="fl-select fl-select--sm"
                          style={{ width: 'auto' }}
                          value={tokenPerms[res] ?? 'none'}
                          onChange={e => {
                            const val = e.target.value
                            setTokenPerms(prev => {
                              const next = { ...prev }
                              if (val === 'none') delete next[res]
                              else next[res] = val as 'read' | 'write'
                              return next
                            })
                          }}
                        >
                          <option value="none">{msg('None')}</option>
                          <option value="read">{msg('Read')}</option>
                          <option value="write">{msg('Write')}</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </>
              )}

              {createdSecret && (
                <Alert tone="info">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong>{msg('Copy your token secret now (it will not be shown again):')}</strong>
                    <code style={{ wordBreak: 'break-all' }}>{createdSecret}</code>
                    <div><CopyButton value={createdSecret} label={msg('Copy secret')} /></div>
                  </div>
                </Alert>
              )}

              <details className="fl-card" style={{ padding: '10px 12px', background: 'var(--fl-bg-subtle)' }}>
                <summary className="fl-small" style={{ cursor: 'pointer', fontWeight: 600 }}>
                  {msg('Connect MCP Client (Claude Code, Codex, Cursor)')}</summary>
                {(() => {
                  const mcpUrl = `${window.location.origin}${withBase('/mcp')}`
                  const tok = createdSecret ?? '<YOUR_FOLIO_PAT>'
                  const cliCmd = `claude mcp add --transport http folio ${mcpUrl} --header "Authorization: Bearer ${tok}"`
                  const jsonSnippet = JSON.stringify({
                    mcpServers: {
                      folio: {
                        type: 'http',
                        url: mcpUrl,
                        headers: { Authorization: `Bearer ${tok}` },
                      },
                    },
                  }, null, 2)
                  return (
                    <div className="fl-stack" style={{ marginTop: 10, gap: 10 }}>
                      <div>
                        <div className="fl-between" style={{ marginBottom: 4 }}>
                          <span className="fl-faint fl-small">{msg('CLI command')}</span>
                          <CopyButton value={cliCmd} label={msg('Copy CLI')} />
                        </div>
                        <pre className="fl-md__pre"><code>{cliCmd}</code></pre>
                      </div>
                      <div>
                        <div className="fl-between" style={{ marginBottom: 4 }}>
                          <span className="fl-faint fl-small">mcpServers JSON</span>
                          <CopyButton value={jsonSnippet} label={msg('Copy JSON')} />
                        </div>
                        <pre className="fl-md__pre"><code>{jsonSnippet}</code></pre>
                      </div>
                    </div>
                  )
                })()}
              </details>

              <div className="fl-table-wrap">
                <table className="fl-table">
                  <thead>
                    <tr>
                      <th>{msg('Name')}</th>
                      <th>{msg('Prefix')}</th>
                      <th>{msg('Scopes')}</th>
                      <th>{msg('Last Used')}</th>
                      <th>{msg('Expires')}</th>
                      {canWriteTokens && <th className="fl-table__actions" style={{ width: 190 }}>{msg('Actions')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {!tokens ? (tokenError ? null : (
                      <tr><td colSpan={canWriteTokens ? 6 : 5}><LoadingStatus>{msg('Loading tokens…')}</LoadingStatus></td></tr>
                    )) : tokens.length === 0 ? (
                      <tr><td colSpan={canWriteTokens ? 6 : 5} className="fl-muted">{msg('No personal access tokens issued.')}</td></tr>
                    ) : (
                      tokens.map(tok => (
                        <tr key={tok.id}>
                          <td>
                            <strong>{tok.name}</strong>
                            {tok.description && <div className="fl-faint" style={{ fontSize: '0.75rem' }}>{tok.description}</div>}
                          </td>
                          <td><code>{tok.prefix}…</code></td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {Object.entries(tok.permissions).map(([k, v]) => (
                                <Badge key={k} tone="accent">{k}:{v}</Badge>
                              ))}
                            </div>
                          </td>
                          <td className="fl-small fl-muted">{tok.lastUsedAt ? formatRelativeTime(tok.lastUsedAt) : msg('Never')}</td>
                          <td className="fl-small">{tok.expiresAt ? formatDateTime(tok.expiresAt) : msg('Never')}</td>
                          {canWriteTokens && (
                            <td className="fl-table__actions">
                              <div style={{ display: 'inline-flex', gap: 4 }}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setEditingToken(tok)
                                    setEditTokenName(tok.name)
                                    setEditTokenDesc(tok.description ?? '')
                                    setEditTokenPerms({ ...tok.permissions })
                                    setEditTokenError(null)
                                  }}
                                >
                                  {msg('Edit')}</Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  actionKey={`token:${tok.id}`}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: msg('Regenerate token'),
                                      message: msg('Rotate secret for "{name}"? Any integration using the old secret will stop working immediately.', { name: tok.name }),
                                      confirmLabel: msg('Regenerate'),
                                    })
                                    if (!ok) return
                                    try {
                                      const res = await api<CreatedTokenResponse>(tokenRegeneratePath(tok.id), { method: 'POST' })
                                      setCreatedSecret(res.secret)
                                      notify.success(msg('Token regenerated'))
                                      await loadTokens()
                                    } catch (err) {
                                      notify.error(err instanceof Error ? err.message : msg('Could not regenerate token'))
                                    }
                                  }}
                                >
                                  {msg('Rotate')}</Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  actionKey={`token:${tok.id}`}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: msg('Revoke token'),
                                      message: msg('Permanently revoke personal access token "{name}"?', { name: tok.name }),
                                      confirmLabel: msg('Revoke'),
                                      tone: 'danger',
                                    })
                                    if (!ok) return
                                    try {
                                      await api(tokenPath(tok.id), { method: 'DELETE' })
                                      notify.success(msg('Token revoked'))
                                      await loadTokens()
                                    } catch (err) {
                                      notify.error(err instanceof Error ? err.message : msg('Revoke failed'))
                                    }
                                  }}
                                >
                                  {msg('Revoke')}
                                </Button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(editingToken)}
        onClose={() => setEditingToken(null)}
        title={editingToken ? msg('Edit Token: {name}', { name: editingToken.name }) : msg('Edit Token')}
        footer={
          <>
            <Button onClick={() => setEditingToken(null)}>{msg('Cancel')}</Button>
            <Button variant="primary" disabled={!editTokenName.trim()} actionKey={`token:${editingToken?.id}`} onClick={saveTokenEdit}>
              {msg('Save Changes')}</Button>
          </>
        }
      >
        {editTokenError && <Alert tone="danger">{editTokenError}</Alert>}
        <Field label={msg('Token label')}>
          <input className="fl-input" value={editTokenName} onChange={e => setEditTokenName(e.target.value)} />
        </Field>
        <Field label={msg('Description')}>
          <input className="fl-input" value={editTokenDesc} onChange={e => setEditTokenDesc(e.target.value)} />
        </Field>
        <div>
          <div className="fl-field__label" style={{ marginBottom: 6 }}>{msg('Resource Scopes')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {TOKEN_RESOURCES.map(res => (
              <label key={res} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.8rem' }}>
                <span>{res}:</span>
                <select
                  className="fl-select fl-select--sm"
                  style={{ width: 'auto' }}
                  value={editTokenPerms[res] ?? 'none'}
                  onChange={e => {
                    const val = e.target.value
                    setEditTokenPerms(prev => {
                      const next = { ...prev }
                      if (val === 'none') delete next[res]
                      else next[res] = val as 'read' | 'write'
                      return next
                    })
                  }}
                >
                  <option value="none">{msg('None')}</option>
                  <option value="read">{msg('Read')}</option>
                  <option value="write">{msg('Write')}</option>
                </select>
              </label>
            ))}
          </div>
        </div>
      </Modal>
    </AppFrame>
  )
}
