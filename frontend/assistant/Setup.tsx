import { useEffect, useId, useRef, useState } from 'react'
import { useAskAI, type ProviderValues } from '@kevinwang15/byok-ai'
import { isAbortError } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { useAssistant } from './config.ts'
import { endpointOf, findModel, formatKeyProblem, listedModels, type AssistantProvider } from './gateway.ts'
import { useAiKeyStore } from './keyStore.ts'
import { ProviderMark } from './ProviderMark.tsx'
import illustration from './folio-ai.svg'

interface SetupError {
  message: string
  detail?: string
  offerHttps?: boolean
  canSkipProbe?: boolean
}

/**
 * Browser-direct model setup with live endpoint/key/model probing (`findModel`) and
 * cross-device server key persistence (`/api/ai/keys`, never proxying LLM requests).
 */
export function Setup({ active }: { active: boolean }) {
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
  const { busy: checking, run: submit } = usePendingAction()
  const [discovering, setDiscovering] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [error, setError] = useState<SetupError | null>(null)
  const { busy: disconnecting, run: removeKey } = usePendingAction()
  const disabled = busy || checking || discovering || disconnecting
  const probeAbort = useRef<AbortController | null>(null)
  const id = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (active) return () => probeAbort.current?.abort()
  }, [active])

  const choose = (provider?: AssistantProvider) => {
    probeAbort.current?.abort()
    setSelected(provider)
    requestAnimationFrame(() => headingRef.current?.focus())
    setValues(
      provider && provider.id === connection?.provider.id
        ? { ...connection.values }
        : { ...provider?.defaultValues },
    )
    setRevealed({})
    setDiscoveredModels([])
    setError(null)
  }

  const reportError = (failure: SetupError) => {
    setError(failure)
    // Only the summary goes through the toast/plugin hook. Provider details stay in the form.
    notify.error(failure.message)
  }

  const changeField = (field: string, value: string) => {
    setValues(prev => ({ ...prev, [field]: value }))
    setError(null)
    if (field !== 'model') setDiscoveredModels([])
  }

  const validSettings = (provider: AssistantProvider) => {
    setError(null)
    const message = provider.validate?.(values)
    if (!message) return true
    const url = endpointOf(values.baseURL)
    const offerHttps = provider.id === 'compatible' && url?.protocol === 'http:' && !url.username && !url.password
    reportError({ message, offerHttps })
    return false
  }

  const beginProbe = () => {
    probeAbort.current?.abort()
    const abort = new AbortController()
    probeAbort.current = abort
    return abort
  }

  const discover = async () => {
    if (!selected?.supportsOpenAiProbe || !validSettings(selected)) return
    const baseUrl = selected.baseUrlOf(values)
    const abort = beginProbe()
    setDiscoveredModels([])
    setDiscovering(true)
    try {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8_000)])
      const result = await listedModels(baseUrl, values.apiKey ?? '', signal)
      if (abort.signal.aborted) return
      if ('problem' in result) {
        reportError({ message: formatKeyProblem(result, endpointOf(baseUrl)?.host ?? 'the API'), detail: result.detail })
        return
      }
      setDiscoveredModels(result.models.slice(0, 40))
      if (!values.model?.trim()) setValues(prev => ({ ...prev, model: result.models[0] }))
    } finally {
      setDiscovering(false)
    }
  }

  const destination = selected?.destination(values)

  const handleSubmit = async (skipProbe = false) => {
    if (!selected || !validSettings(selected)) return

    const baseUrl = selected.baseUrlOf(values)
    const apiKey = (values.apiKey ?? '').trim()
    let resolvedModel = (values.model ?? '').trim()

    if (selected.supportsOpenAiProbe && (!skipProbe || !resolvedModel)) {
      const abort = beginProbe()
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)])
      const preferred = resolvedModel ? [resolvedModel] : []
      const probed = await findModel({ baseUrl, apiKey, preferredModels: preferred, signal })
      if (abort.signal.aborted) return
      if ('problem' in probed) {
        const host = endpointOf(baseUrl)?.host ?? 'the API'
        reportError({
          message: formatKeyProblem(probed, host),
          detail: probed.detail,
          canSkipProbe: Boolean(resolvedModel) && probed.problem !== 'invalidEndpoint',
        })
        return
      }
      resolvedModel = probed.model
    } else if (!resolvedModel) {
      reportError({ message: 'Enter a model ID.' })
      return
    }

    const finalValues: ProviderValues = { ...values, baseURL: baseUrl, apiKey, model: resolvedModel }
    const problem = connect(selected, finalValues)
    if (problem) {
      reportError({ message: text.connectProblem(problem) })
      return
    }
    if (canPersistKey) {
      try {
        await controller.save({ providerId: selected.id, baseUrl, apiKey, model: resolvedModel })
      } catch (error) {
        if (isAbortError(error)) return
        notify.warning('Connected in this browser, but Folio could not save your AI key to your account. Try saving again in AI settings.')
      }
    }
    setPage('chat')
  }

  const retrySavedKey = async () => {
    const failure = await controller.retry(canPersistKey)
    if (!failure) return
    if (failure.stage === 'model') {
      notify.error(formatKeyProblem(failure.problem, endpointOf(failure.key.baseUrl)?.host ?? 'the API'))
    } else if (!isAbortError(failure.error)) {
      notify.error('Could not load your saved AI key. Try again.')
    }
  }

  const handleDisconnect = async () => {
    probeAbort.current?.abort()
    if (canPersistKey) {
      try {
        await controller.remove()
      } catch (error) {
        if (isAbortError(error)) return
        notify.error('Could not remove your saved AI key. Try disconnecting again.')
        return
      }
    }
    disconnect()
  }

  return (
    <section className="fl-ai-setup" aria-labelledby={`${id}-title`}>
      {selected && providers.length > 1 && (
        <button className="fl-ai-back" type="button" disabled={disabled} onClick={() => choose()}>
          <Icon name="arrowLeft" size={15} /> All providers
        </button>
      )}
      <div className="fl-ai-setup-heading">
        {selected ? (
          <ProviderMark provider={selected.id} />
        ) : (
          <img src={illustration} alt="" width={200} height={108} className="fl-ai-illustration" />
        )}
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>
          {selected ? selected.name : 'Choose an AI provider'}
        </h2>
        <p>
          {selected
            ? selected.description
            : 'Connect your own model to search your workspace, summarize documents, and draft new pages.'}
        </p>
      </div>

      {keyState.status === 'loading' && !connection && (
        <p className="fl-row fl-small fl-muted" role="status">
          <span className="fl-spinner" aria-hidden="true" /> Loading your saved connection…
        </p>
      )}

      {keyState.status === 'failed' && !connection && (
        <div className="fl-ai-error" role="alert">
          <div className="fl-between">
            <span>
              {keyState.failure.stage === 'load'
                ? `Could not load your saved AI key: ${keyState.failure.error.message}`
                : formatKeyProblem(
                    keyState.failure.problem,
                    endpointOf(keyState.failure.key.baseUrl)?.host ?? 'the API',
                  )}
            </span>
            <Button size="sm" disabled={disabled} onClick={retrySavedKey}>Retry</Button>
          </div>
        </div>
      )}

      {selected ? (
        <form
          onSubmit={event => {
            event.preventDefault()
            if (!disabled) submit(() => handleSubmit(false))
          }}
        >
          <fieldset disabled={disabled} className="fl-ai-fields">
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
                      onChange={e => changeField(field.name, e.target.value)}
                    />
                    {isModelField && (
                      <Button
                        size="sm"
                        variant="ghost"
                        busy={discovering}
                        onClick={discover}
                        title="Query /models on this endpoint"
                      >
                        List models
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
                    <>
                      <datalist id={listId}>
                        {discoveredModels.map(m => <option key={m} value={m} />)}
                      </datalist>
                      <span className="fl-small fl-muted" role="status">
                        {discoveredModels.length} model suggestion{discoveredModels.length === 1 ? '' : 's'}. Clear the field to see suggestions.
                      </span>
                    </>
                  )}
                </div>
              )
            })}
          </fieldset>

          {error && (
            <div className="fl-ai-error" role="alert">
              <p>{error.message}</p>
              {error.offerHttps && (
                <Button size="sm" onClick={() => changeField('baseURL', values.baseURL.trim().replace(/^http:/i, 'https:'))}>
                  Use HTTPS
                </Button>
              )}
              {error.detail && <p className="fl-mono fl-small" style={{ marginTop: 4, opacity: 0.85 }}>{error.detail}</p>}
            </div>
          )}

          <div className="fl-ai-note">
            <Icon name="lock" size={14} />
            <p>
              Your browser sends requests directly to <strong>{destination ?? 'the configured endpoint'}</strong>.
              {canPersistKey ? ' Folio saves your API key to your account.' : ' Your key stays in this browser.'}
            </p>
          </div>

          <div className="fl-ai-setup-actions">
            <Button type="submit" size="lg" variant="primary" busy={checking} disabled={busy || discovering || disconnecting}>
              {checking ? 'Connecting…' : connection ? 'Save changes' : 'Connect'}
            </Button>
            {connection && (
              <Button disabled={busy || disconnecting} onClick={() => { probeAbort.current?.abort(); setPage('chat') }}>
                Cancel
              </Button>
            )}
            {error?.canSkipProbe && (
              <Button size="sm" disabled={disabled} onClick={() => submit(() => handleSubmit(true))}>
                Connect without testing
              </Button>
            )}
          </div>
        </form>
      ) : (
        <>
          <ul className="fl-ai-providers">
            {providers.map(provider => (
              <li key={provider.id}>
                <button type="button" disabled={disabled} onClick={() => choose(provider)}>
                  <ProviderMark provider={provider.id} />
                  <span className="fl-ai-provider-copy">
                    <strong>{provider.name}</strong>
                    <span>{provider.description}</span>
                  </span>
                  <Icon name="chevronRight" size={17} />
                </button>
              </li>
            ))}
          </ul>
          <p className="fl-ai-provider-note">
            <Icon name="lock" size={14} />
            <span>Your browser connects directly to the provider.</span>
          </p>
        </>
      )}

      {connection && (
        <div className="fl-ai-disconnect">
          <p>
            <strong>Connected to {connection.provider.name}.</strong> Disconnecting removes the saved key while keeping your conversation history.
          </p>
          <Button disabled={disabled} busy={disconnecting} onClick={() => removeKey(handleDisconnect)}>Disconnect</Button>
        </div>
      )}
    </section>
  )
}
