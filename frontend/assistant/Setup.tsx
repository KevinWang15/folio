import { useEffect, useId, useRef, useState } from 'react'
import { useAskAI, type ProviderValues } from '@kevinwang15/byok-ai'
import { useSession } from '../session/SessionProvider.tsx'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { useAssistant } from './config.ts'
import { endpointOf, findModel, formatKeyProblem, listedModels, type AssistantProvider } from './gateway.ts'
import { useAiKeyStore } from './keyStore.ts'

/**
 * Browser-direct model setup with live endpoint/key/model probing (`findModel`) and
 * cross-device server key persistence (`/api/ai/keys`, never proxying LLM requests).
 */
export function Setup() {
  const { providers } = useAssistant()
  const { session } = useSession()
  const { connection, connect, disconnect, setPage, busy, text } = useAskAI()
  const { controller, state: keyState } = useAiKeyStore()
  const canPersistKey = Boolean(session?.user && session.abilities.global.includes('ai.use'))

  const connected = providers.find(provider => provider.id === connection?.provider.id)
  const [selected, setSelected] = useState<AssistantProvider | undefined>(connected ?? (providers.length === 1 ? providers[0] : undefined))
  const [values, setValues] = useState<ProviderValues>(() => {
    if (connection?.values) return { ...connection.values }
    if (keyState.status === 'ready') {
      return { baseURL: keyState.key.baseUrl, apiKey: keyState.key.apiKey, model: keyState.key.model ?? '' }
    }
    return { ...(providers.length === 1 ? providers[0]?.defaultValues : undefined) }
  })
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [checking, setChecking] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null)
  const probeAbort = useRef<AbortController | null>(null)
  const id = useId()

  useEffect(() => () => probeAbort.current?.abort(), [])

  const choose = (provider?: AssistantProvider) => {
    probeAbort.current?.abort()
    setSelected(provider)
    setValues(
      provider && provider.id === connection?.provider.id
        ? { ...connection.values }
        : { ...provider?.defaultValues },
    )
    setRevealed({})
    setDiscoveredModels([])
    setError(null)
  }

  const discover = async () => {
    if (!selected?.supportsOpenAiProbe) return
    const baseUrl = selected.baseUrlOf(values)
    if (!baseUrl) return
    setDiscovering(true)
    try {
      const models = await listedModels(baseUrl, (values.apiKey ?? '').trim(), AbortSignal.timeout(8_000))
      setDiscoveredModels(models.slice(0, 40))
      if (models.length > 0 && !(values.model ?? '').trim()) {
        setValues(prev => ({ ...prev, model: models[0]! }))
      }
    } finally {
      setDiscovering(false)
    }
  }

  const destination = selected?.destination(values)

  const handleSubmit = async (skipProbe = false) => {
    if (!selected) return
    setError(null)
    const validation = selected.validate?.(values)
    if (validation) {
      setError({ message: validation })
      return
    }

    const baseUrl = selected.baseUrlOf(values)
    const apiKey = (values.apiKey ?? '').trim()
    let resolvedModel = (values.model ?? '').trim()

    if (selected.supportsOpenAiProbe && (!skipProbe || !resolvedModel)) {
      probeAbort.current?.abort()
      const abort = new AbortController()
      probeAbort.current = abort
      setChecking(true)
      try {
        const preferred = resolvedModel ? [resolvedModel] : []
        const probed = await findModel({ baseUrl, apiKey, preferredModels: preferred, signal: abort.signal })
        if (abort.signal.aborted) return
        if ('problem' in probed) {
          const host = endpointOf(baseUrl)?.host ?? baseUrl
          setError({ message: formatKeyProblem(probed, host), detail: probed.detail })
          return
        }
        resolvedModel = probed.model
      } finally {
        setChecking(false)
      }
    } else if (!resolvedModel) {
      setError({ message: 'Enter a model ID.' })
      return
    }

    const finalValues: ProviderValues = { ...values, baseURL: baseUrl, apiKey, model: resolvedModel }
    const problem = connect(selected, finalValues)
    if (problem) {
      setError({ message: text.connectProblem(problem) })
      return
    }
    if (canPersistKey) {
      try {
        await controller.save({ providerId: selected.id, baseUrl, apiKey, model: resolvedModel })
      } catch {
        // Browser connection already active; server sync is best-effort if network flickered.
      }
    }
    setPage('chat')
  }

  const handleDisconnect = async () => {
    probeAbort.current?.abort()
    disconnect()
    if (canPersistKey) {
      await controller.remove().catch(() => undefined)
    }
  }

  return (
    <section className="fl-ai-setup" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{selected ? selected.name : 'Choose a model provider'}</h3>
      <p className="fl-ai-setup-intro">
        Folio AI connects directly from your browser with full document tools, virtual JS workspace, image input, and page element picking — bounded by your RBAC permissions.
      </p>

      {keyState.status === 'loading' && !connection && (
        <p className="fl-muted fl-small">Loading your saved AI connection…</p>
      )}

      {keyState.status === 'failed' && !connection && (
        <div className="fl-ai-error" role="alert">
          <div className="fl-between">
            <span>
              {keyState.failure.stage === 'load'
                ? `Could not load your saved AI key: ${keyState.failure.error.message}`
                : formatKeyProblem(
                    keyState.failure.problem,
                    endpointOf(keyState.failure.key.baseUrl)?.host ?? keyState.failure.key.baseUrl,
                  )}
            </span>
            <Button size="sm" onClick={() => controller.retry(canPersistKey)}>Retry</Button>
          </div>
        </div>
      )}

      {selected ? (
        <form
          onSubmit={event => {
            event.preventDefault()
            void handleSubmit(false)
          }}
        >
          <p className="fl-muted fl-small">{selected.description}</p>
          <fieldset disabled={busy || checking} className="fl-ai-fields">
            <legend className="fl-sr-only">{selected.name} settings</legend>
            {selected.fields?.map(field => {
              const inputId = `${id}-${field.name}`
              const secret = field.type === 'password'
              const isModelField = field.name === 'model' && selected.supportsOpenAiProbe
              const listId = isModelField ? `${id}-models` : undefined
              return (
                <div key={field.name} className="fl-field">
                  <label htmlFor={inputId} className="fl-field__label">
                    {field.label}
                    {!field.required && <span className="fl-muted"> (optional)</span>}
                  </label>
                  <span className="fl-ai-input">
                    <input
                      id={inputId}
                      className="fl-ai-input__bare"
                      autoComplete="off"
                      spellCheck={false}
                      list={listId}
                      required={field.required}
                      placeholder={field.placeholder}
                      type={secret && revealed[field.name] ? 'text' : field.type ?? 'text'}
                      value={values[field.name] ?? ''}
                      onChange={e => setValues({ ...values, [field.name]: e.target.value })}
                    />
                    {isModelField && (
                      <Button
                        size="sm"
                        variant="ghost"
                        busy={discovering}
                        onClick={() => void discover()}
                        title="Query /models on this endpoint"
                      >
                        List
                      </Button>
                    )}
                    {secret && (
                      <IconButton
                        icon={revealed[field.name] ? 'eyeOff' : 'eye'}
                        size="sm"
                        aria-pressed={Boolean(revealed[field.name])}
                        label={`${revealed[field.name] ? 'Hide' : 'Show'} ${field.label.toLowerCase()}`}
                        onClick={() => setRevealed({ ...revealed, [field.name]: !revealed[field.name] })}
                      />
                    )}
                  </span>
                  {listId && discoveredModels.length > 0 && (
                    <datalist id={listId}>
                      {discoveredModels.map(m => <option key={m} value={m} />)}
                    </datalist>
                  )}
                </div>
              )
            })}
          </fieldset>

          {error && (
            <div className="fl-ai-error" role="alert">
              <p>{error.message}</p>
              {error.detail && <p className="fl-mono fl-small" style={{ marginTop: 4, opacity: 0.85 }}>{error.detail}</p>}
            </div>
          )}

          <div className="fl-ai-note">
            <Icon name="lock" size={14} />
            <p>
              Model requests stream directly from your browser to <strong>{destination ?? 'the configured endpoint'}</strong> — Folio never proxies your prompts.
              {canPersistKey ? ' Your key is saved to your account so you stay connected across sessions.' : ' Your key stays in this browser.'}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {providers.length > 1 && <Button disabled={busy || checking} onClick={() => choose()}>Other providers</Button>}
            {connection && (
              <Button disabled={busy} onClick={() => { probeAbort.current?.abort(); setPage('chat') }}>
                Cancel
              </Button>
            )}
            <Button type="submit" variant="primary" busy={checking} disabled={busy}>
              {checking ? 'Testing connection…' : connection ? 'Verify & Save' : 'Verify & Connect'}
            </Button>
            {error && (values.model ?? '').trim() && (
              <Button size="sm" disabled={busy || checking} onClick={() => void handleSubmit(true)}>
                Save without probing
              </Button>
            )}
          </div>
        </form>
      ) : (
        <ul className="fl-ai-providers">
          {providers.map(provider => (
            <li key={provider.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => choose(provider)}
                className={provider.featured ? 'fl-ai-provider--featured' : undefined}
              >
                <span>
                  <strong>{provider.name}</strong>
                  <span>{provider.description}</span>
                </span>
                <Icon name="chevronRight" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {connection && (
        <div className="fl-ai-disconnect">
          <p>
            <strong>Connected to {connection.provider.name}.</strong> Disconnecting removes the saved key while keeping your conversation history.
          </p>
          <Button disabled={busy || checking} onClick={() => void handleDisconnect()}>Disconnect</Button>
        </div>
      )}
    </section>
  )
}
