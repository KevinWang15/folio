import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  TOKEN_RESOURCES,
  TOKENS_PATH,
  tokenPath,
  type CreatedTokenResponse,
  type TokenPermissions,
  type TokenSummary,
} from '#shared/tokens.ts'
import { api } from '../api.ts'
import { ACCENTS, getStoredAccent, getStoredTheme, switchAccent, switchTheme, type AccentName, type ThemeMode } from '../lib/theme.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Alert, Badge, Button, CopyButton, Field } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function SettingsPage() {
  const [theme, setTheme] = useState<ThemeMode>(getStoredTheme)
  const [accent, setAccent] = useState<AccentName>(getStoredAccent)

  // AI BYOK config
  const [aiUrl, setAiUrl] = useState('https://api.openai.com/v1')
  const [aiKey, setAiKey] = useState('')
  const [aiModel, setAiModel] = useState('gpt-4o-mini')
  const [savingAi, setSavingAi] = useState(false)

  // Personal Access Tokens
  const [tokens, setTokens] = useState<TokenSummary[]>([])
  const [tokenName, setTokenName] = useState('')
  const [tokenPerms, setTokenPerms] = useState<TokenPermissions>({ docs: 'write', spaces: 'read', comments: 'write', versions: 'write' })
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)

  const loadAll = useCallback(async () => {
    const [settings, tokRes] = await Promise.all([
      api<{ aiConfig?: { apiUrl?: string; apiKey?: string; model?: string } | null }>('/api/settings').catch(() => null),
      api<{ tokens: TokenSummary[] }>(TOKENS_PATH).catch(() => ({ tokens: [] })),
    ])
    if (settings?.aiConfig) {
      if (settings.aiConfig.apiUrl) setAiUrl(settings.aiConfig.apiUrl)
      if (settings.aiConfig.apiKey) setAiKey(settings.aiConfig.apiKey)
      if (settings.aiConfig.model) setAiModel(settings.aiConfig.model)
    }
    setTokens(tokRes.tokens)
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadAll() })
    return () => { active = false }
  }, [loadAll])

  const saveAiConfig = async () => {
    setSavingAi(true)
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: {
          aiConfig: aiKey.trim()
            ? { apiUrl: aiUrl.trim(), apiKey: aiKey.trim(), model: aiModel.trim() }
            : null,
        },
      })
      toast.success('AI provider settings saved')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save AI settings')
    } finally {
      setSavingAi(false)
    }
  }

  const createToken = async () => {
    if (!tokenName.trim()) return
    try {
      const res = await api<CreatedTokenResponse>(TOKENS_PATH, {
        method: 'POST',
        body: { name: tokenName.trim(), permissions: tokenPerms, expiresInDays: 90 },
      })
      setCreatedSecret(res.secret)
      setTokenName('')
      toast.success('Personal access token created')
      await loadAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create token')
    }
  }

  return (
    <AppFrame topbarLeft={<strong>Settings</strong>}>
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 820 }}>
          {/* Appearance */}
          <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h2>Appearance</h2>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['system', 'light', 'dark'] as const).map(mode => (
                <Button
                  key={mode}
                  variant={theme === mode ? 'primary' : 'default'}
                  onClick={e => {
                    setTheme(mode)
                    switchTheme(mode, { x: e.clientX, y: e.clientY })
                    void api('/api/settings', { method: 'PATCH', body: { theme: mode } }).catch(() => undefined)
                  }}
                >
                  {mode[0]!.toUpperCase() + mode.slice(1)}
                </Button>
              ))}
            </div>
            <div className="fl-swatches">
              {ACCENTS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="fl-swatch"
                  title={item.label}
                  aria-pressed={accent === item.id}
                  style={{ background: item.color }}
                  onClick={() => {
                    setAccent(item.id)
                    switchAccent(item.id)
                    void api('/api/settings', { method: 'PATCH', body: { accent: item.id } }).catch(() => undefined)
                  }}
                />
              ))}
            </div>
          </section>

          {/* AI Provider (BYOK) */}
          <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <h2>AI Assistant &amp; Copilot (BYOK)</h2>
              <p className="fl-muted fl-small">
                Configure any OpenAI-compatible endpoint (OpenAI, Ollama, LiteLLM, corporate gateway) for Ask AI &amp; Inline Copilot.
              </p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="OpenAI-compatible Base URL">
                <input className="fl-input" value={aiUrl} onChange={e => setAiUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
              </Field>
              <Field label="Model ID">
                <input className="fl-input" value={aiModel} onChange={e => setAiModel(e.target.value)} placeholder="gpt-4o-mini" />
              </Field>
            </div>
            <Field label="API Key">
              <input className="fl-input" type="password" value={aiKey} onChange={e => setAiKey(e.target.value)} placeholder="sk-..." />
            </Field>
            <div>
              <Button variant="primary" busy={savingAi} onClick={() => void saveAiConfig()}>Save AI Configuration</Button>
            </div>
          </section>

          {/* Personal Access Tokens & MCP */}
          <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <h2>Personal Access Tokens &amp; MCP Server</h2>
              <p className="fl-muted fl-small">
                Generate scoped <code>flpat_</code> tokens for REST automation or connecting AI coding agents to Folio&apos;s MCP endpoint at <code>{window.location.origin}/mcp</code>.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="fl-input" placeholder="Token label (e.g. Coding Agent MCP)" value={tokenName} onChange={e => setTokenName(e.target.value)} />
              <Button variant="primary" icon="key" disabled={!tokenName.trim()} onClick={() => void createToken()}>Generate Token</Button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {TOKEN_RESOURCES.map(res => (
                <label key={res} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.8rem' }}>
                  <span>{res}:</span>
                  <select
                    className="fl-select"
                    style={{ height: 24, width: 'auto', fontSize: '0.76rem', padding: '0 6px' }}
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

            {createdSecret && (
              <Alert tone="info">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <strong>Copy your new token now (it will not be shown again):</strong>
                  <code style={{ wordBreak: 'break-all' }}>{createdSecret}</code>
                  <div><CopyButton value={createdSecret} label="Copy secret" /></div>
                </div>
              </Alert>
            )}

            <div className="fl-table-wrap">
              <table className="fl-table">
                <thead>
                  <tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Expires</th><th style={{ width: 80 }}>Action</th></tr>
                </thead>
                <tbody>
                  {tokens.length === 0 ? (
                    <tr><td colSpan={5} className="fl-muted">No personal access tokens issued.</td></tr>
                  ) : (
                    tokens.map(tok => (
                      <tr key={tok.id}>
                        <td><strong>{tok.name}</strong></td>
                        <td><code>{tok.prefix}…</code></td>
                        <td>
                          {Object.entries(tok.permissions).map(([k, v]) => (
                            <Badge key={k} tone="accent" className="fl-small">{k}:{v}</Badge>
                          ))}
                        </td>
                        <td className="fl-small">{tok.expiresAt ? formatDateTime(tok.expiresAt) : 'Never'}</td>
                        <td>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              await api(tokenPath(tok.id), { method: 'DELETE' })
                              toast.success('Token revoked')
                              await loadAll()
                            }}
                          >
                            Revoke
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </AppFrame>
  )
}
