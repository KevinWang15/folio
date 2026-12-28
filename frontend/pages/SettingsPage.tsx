import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { usePendingAction, usePendingForm } from '../ui/usePendingAction.ts'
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
import { ActionButton, Alert, Avatar, Badge, Button, confirm, CopyButton, Field, LoadingStatus, Modal, Switch } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function SettingsPage() {
  const { session, refresh, canGlobal, blockHandlesEnabled, setBlockHandlesEnabled } = useSession()
  const handles = usePendingAction('block-handles')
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

  useEffect(() => {
    document.title = 'Settings — Folio'
  }, [])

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
        setTokenError(err instanceof ApiError ? err.message : 'Could not load personal access tokens.')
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
      setPwError(`New password must be at least ${PASSWORD_LOGIN_LIMITS.passwordMin} characters.`)
      return
    }
    if (newPassword !== confirmPassword) {
      setPwError('New password and confirmation do not match.')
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
      notify.success('Password updated')
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Failed to update password.')
    }
  })

  const createToken = async () => {
    if (!tokenName.trim()) return
    if (Object.keys(tokenPerms).length === 0) {
      setTokenError('Select at least one resource permission for the token.')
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
      notify.success('Personal access token created')
      await loadTokens()
    } catch (err) {
      setTokenError(err instanceof ApiError ? err.message : 'Failed to create token.')
    }
  }

  const saveTokenEdit = async () => {
    if (!editingToken || !editTokenName.trim()) return
    if (Object.keys(editTokenPerms).length === 0) {
      setEditTokenError('Select at least one resource permission.')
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
      notify.success('Token updated')
      await loadTokens()
    } catch (err) {
      setEditTokenError(err instanceof ApiError ? err.message : 'Could not update token.')
    }
  }

  return (
    <AppFrame topbarLeft={<strong>Settings</strong>}>
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 840 }}>
          {/* Profile & Avatar */}
          {session?.user && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2>Profile</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="fl-avatar-trigger"
                  disabled={!canWriteSettings}
                  onClick={() => setAvatarOpen(true)}
                  title={canWriteSettings ? 'Change profile avatar' : session.user.name}
                  aria-label="Change profile avatar"
                >
                  <Avatar name={session.user.name} src={session.user.avatar} size={56} />
                  {canWriteSettings && (
                    <span className="fl-avatar-trigger__badge" aria-hidden="true">
                      <span style={{ fontSize: 11 }}>Edit</span>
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
                    {session.user.avatar ? 'Change Avatar' : 'Upload Avatar'}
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
            <h2>Appearance</h2>
            <div className="fl-appearance__group">
              <div className="fl-appearance__head">
                <span className="fl-appearance__label">Block handles</span>
                <Switch label="Block handles" checked={blockHandlesEnabled} disabled={handles.busy}
                  onChange={enabled => handles.run(() => setBlockHandlesEnabled(enabled))} />
              </div>
              <span className="fl-small">Hover over a block in Edit mode to insert a block or drag it to a new position. Press Alt+F10 to focus the controls.</span>
            </div>
            <div className="fl-appearance__group" style={{ maxWidth: 320 }}>
              <div className="fl-appearance__head">
                <span className="fl-appearance__label">Document Canvas Width</span>
              </div>
              <div className="fl-theme-seg" role="radiogroup" aria-label="Document canvas width">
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
                    {w === 'normal' ? 'Standard' : 'Wide'}
                  </ActionButton>
                ))}
              </div>
            </div>
          </section>

          {/* Notifications & Browser Web Push */}
          {canReadNotifications && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <h2>Notifications</h2>
                <Link to="/notifications" className="fl-small" style={{ fontWeight: 540 }}>
                  Open inbox →
                </Link>
              </div>
              <DesktopPushControl variant="card" />
            </section>
          )}

          {/* Browser-Direct AI Connection */}
          {canUseAi && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h2>AI Assistant &amp; Inline Copilot</h2>
                  <p className="fl-muted fl-small" style={{ marginTop: 2 }}>
                    Your browser connects directly to your configured OpenAI-compatible provider or gateway. Folio never proxies LLM calls.
                  </p>
                </div>
                <Badge
                  className="fl-shrink-0"
                  tone={aiKeyState.status === 'ready' ? 'success' : aiKeyState.status === 'failed' ? 'danger' : 'neutral'}
                >
                  {aiKeyState.status === 'ready'
                    ? 'Connected'
                    : aiKeyState.status === 'loading'
                      ? 'Checking…'
                      : aiKeyState.status === 'failed'
                        ? 'Needs attention'
                        : 'Not configured'}
                </Badge>
              </div>

              {aiKeyState.status === 'ready' && (
                <div className="fl-small" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div><strong>Endpoint:</strong> <code>{aiKeyState.key.baseUrl}</code></div>
                  <div><strong>Model:</strong> <code>{aiKeyState.key.model}</code></div>
                  <div className="fl-faint">Updated {formatRelativeTime(aiKeyState.key.updatedAt)}</div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="primary" icon="sparkles" onClick={() => askHost.openFloating({ page: 'settings' })}>
                  {aiKeyState.status === 'ready' ? 'Manage AI Connection' : 'Connect AI Provider'}
                </Button>
                {aiKeyState.status === 'ready' && (
                  <Button
                    variant="danger"
                    onClick={async () => {
                      const ok = await confirm({
                        title: 'Disconnect AI provider',
                        message: 'Remove your saved AI API key from Folio?',
                        confirmLabel: 'Disconnect',
                        tone: 'danger',
                      })
                      if (!ok) return
                      await aiKeyController.remove()
                      notify.success('AI provider disconnected')
                    }}
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            </section>
          )}

          {/* Account Password */}
          {session?.user && !session.impersonator && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <h2>Account Password</h2>
                <p className="fl-muted fl-small">
                  Update your local sign-in password. Accounts that sign in exclusively via SSO do not require a local password.
                </p>
              </div>
              {pwError && <Alert tone="danger">{pwError}</Alert>}
              <form onSubmit={submitPasswordChange} style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 420 }}>
                <Field label="Current password">
                  <input
                    className="fl-input"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={e => setCurrentPassword(e.target.value)}
                    required
                  />
                </Field>
                <Field label="New password" hint={`At least ${PASSWORD_LOGIN_LIMITS.passwordMin} characters.`}>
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
                <Field label="Confirm new password">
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
                  <Button type="submit" variant="primary" busy={pwBusy}>Update Password</Button>
                </div>
              </form>
            </section>
          )}

          {/* Personal Access Tokens & MCP */}
          {canReadTokens && (
            <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <h2>Personal Access Tokens &amp; MCP Server</h2>
                <p className="fl-muted fl-small">
                  Generate scoped <code>flpat_</code> tokens for REST automation or connecting AI coding agents to Folio&apos;s MCP endpoint at <code>{`${window.location.origin}${withBase('/mcp')}`}</code>.
                </p>
              </div>

              {tokenError && <Alert tone="danger">{tokenError}</Alert>}

              {canWriteTokens && (
                <>
                  <div className="fl-grid-pat">
                    <Field label="Token label">
                      <input
                        className="fl-input"
                        placeholder="e.g. Coding Agent MCP"
                        value={tokenName}
                        onChange={e => setTokenName(e.target.value)}
                      />
                    </Field>
                    <Field label="Description (optional)">
                      <input
                        className="fl-input"
                        placeholder="What uses this token?"
                        value={tokenDesc}
                        onChange={e => setTokenDesc(e.target.value)}
                      />
                    </Field>
                    <Field label="Expires">
                      <select
                        className="fl-select"
                        value={tokenExpiry}
                        onChange={e => setTokenExpiry(e.target.value as typeof tokenExpiry)}
                      >
                        <option value="7">7 days</option>
                        <option value="30">30 days</option>
                        <option value="90">90 days</option>
                        <option value="365">1 year</option>
                        <option value="never">Never</option>
                      </select>
                    </Field>
                    <Button variant="primary" icon="key" disabled={!tokenName.trim()} actionKey="new-token" onClick={createToken}>
                      Generate
                    </Button>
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
                          <option value="none">None</option>
                          <option value="read">Read</option>
                          <option value="write">Write</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </>
              )}

              {createdSecret && (
                <Alert tone="info">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong>Copy your token secret now (it will not be shown again):</strong>
                    <code style={{ wordBreak: 'break-all' }}>{createdSecret}</code>
                    <div><CopyButton value={createdSecret} label="Copy secret" /></div>
                  </div>
                </Alert>
              )}

              <details className="fl-card" style={{ padding: '10px 12px', background: 'var(--fl-bg-subtle)' }}>
                <summary className="fl-small" style={{ cursor: 'pointer', fontWeight: 600 }}>
                  Connect MCP Client (Claude Code, Codex, Cursor)
                </summary>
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
                          <span className="fl-faint fl-small">CLI command</span>
                          <CopyButton value={cliCmd} label="Copy CLI" />
                        </div>
                        <pre className="fl-md__pre"><code>{cliCmd}</code></pre>
                      </div>
                      <div>
                        <div className="fl-between" style={{ marginBottom: 4 }}>
                          <span className="fl-faint fl-small">mcpServers JSON</span>
                          <CopyButton value={jsonSnippet} label="Copy JSON" />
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
                      <th>Name</th>
                      <th>Prefix</th>
                      <th>Scopes</th>
                      <th>Last Used</th>
                      <th>Expires</th>
                      {canWriteTokens && <th className="fl-table__actions" style={{ width: 190 }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {!tokens ? (tokenError ? null : (
                      <tr><td colSpan={canWriteTokens ? 6 : 5}><LoadingStatus>Loading tokens…</LoadingStatus></td></tr>
                    )) : tokens.length === 0 ? (
                      <tr><td colSpan={canWriteTokens ? 6 : 5} className="fl-muted">No personal access tokens issued.</td></tr>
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
                          <td className="fl-small fl-muted">{tok.lastUsedAt ? formatRelativeTime(tok.lastUsedAt) : 'Never'}</td>
                          <td className="fl-small">{tok.expiresAt ? formatDateTime(tok.expiresAt) : 'Never'}</td>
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
                                  Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  actionKey={`token:${tok.id}`}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: 'Regenerate token',
                                      message: `Rotate secret for "${tok.name}"? Any integration using the old secret will stop working immediately.`,
                                      confirmLabel: 'Regenerate',
                                    })
                                    if (!ok) return
                                    try {
                                      const res = await api<CreatedTokenResponse>(tokenRegeneratePath(tok.id), { method: 'POST' })
                                      setCreatedSecret(res.secret)
                                      notify.success('Token regenerated')
                                      await loadTokens()
                                    } catch (err) {
                                      notify.error(err instanceof Error ? err.message : 'Could not regenerate token')
                                    }
                                  }}
                                >
                                  Rotate
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  actionKey={`token:${tok.id}`}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: 'Revoke token',
                                      message: `Permanently revoke personal access token "${tok.name}"?`,
                                      confirmLabel: 'Revoke',
                                      tone: 'danger',
                                    })
                                    if (!ok) return
                                    try {
                                      await api(tokenPath(tok.id), { method: 'DELETE' })
                                      notify.success('Token revoked')
                                      await loadTokens()
                                    } catch (err) {
                                      notify.error(err instanceof Error ? err.message : 'Revoke failed')
                                    }
                                  }}
                                >
                                  Revoke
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
        title={editingToken ? `Edit Token: ${editingToken.name}` : 'Edit Token'}
        footer={
          <>
            <Button onClick={() => setEditingToken(null)}>Cancel</Button>
            <Button variant="primary" disabled={!editTokenName.trim()} actionKey={`token:${editingToken?.id}`} onClick={saveTokenEdit}>
              Save Changes
            </Button>
          </>
        }
      >
        {editTokenError && <Alert tone="danger">{editTokenError}</Alert>}
        <Field label="Token label">
          <input className="fl-input" value={editTokenName} onChange={e => setEditTokenName(e.target.value)} />
        </Field>
        <Field label="Description">
          <input className="fl-input" value={editTokenDesc} onChange={e => setEditTokenDesc(e.target.value)} />
        </Field>
        <div>
          <div className="fl-field__label" style={{ marginBottom: 6 }}>Resource Scopes</div>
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
                  <option value="none">None</option>
                  <option value="read">Read</option>
                  <option value="write">Write</option>
                </select>
              </label>
            ))}
          </div>
        </div>
      </Modal>
    </AppFrame>
  )
}
