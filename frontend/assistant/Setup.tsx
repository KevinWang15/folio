import { useId, useState } from 'react'
import { useAskAI, type ProviderValues } from '@kevinwang15/byok-ai'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { useAssistant } from './config.ts'
import type { AssistantProvider } from './providers.ts'

/**
 * In-panel model provider selector and BYOK configuration. One connection serves both the
 * floating Ask AI / Build with AI panel and Folio's Inline `/ai` Copilot.
 */
export function Setup() {
  const { providers } = useAssistant()
  const { connection, connect, disconnect, setPage, busy, text } = useAskAI()
  const connected = providers.find(provider => provider.id === connection?.provider.id)
  const [selected, setSelected] = useState<AssistantProvider | undefined>(connected)
  const [values, setValues] = useState<ProviderValues>(connection?.values ?? {})
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const id = useId()

  const choose = (provider?: AssistantProvider) => {
    setSelected(provider)
    setValues(
      provider && provider.id === connection?.provider.id
        ? { ...connection.values }
        : { ...provider?.defaultValues },
    )
    setRevealed({})
    setError('')
  }

  const Form = selected?.Form
  const destination = selected?.destination(values)

  return (
    <section className="fl-ai-setup" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{selected ? selected.name : 'Choose a model provider'}</h3>
      <p className="fl-ai-setup-intro">
        Folio AI runs directly in your browser with full document tools, virtual JS workspace, image input, and page element picking — always bounded by your RBAC permissions.
      </p>

      {selected ? (
        <form
          onSubmit={event => {
            event.preventDefault()
            const problem = connect(selected, values)
            setError(problem ? text.connectProblem(problem) : '')
          }}
        >
          <p className="fl-muted fl-small">{selected.description}</p>
          <fieldset disabled={busy} className="fl-ai-fields">
            <legend className="fl-sr-only">{selected.name} settings</legend>
            {Form ? (
              <Form values={values} onChange={setValues} />
            ) : (
              selected.fields?.map(field => {
                const inputId = `${id}-${field.name}`
                const secret = field.type === 'password'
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
                        required={field.required}
                        placeholder={field.placeholder}
                        type={secret && revealed[field.name] ? 'text' : field.type ?? 'text'}
                        value={values[field.name] ?? ''}
                        onChange={e => setValues({ ...values, [field.name]: e.target.value })}
                      />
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
                  </div>
                )
              })
            )}
          </fieldset>

          {error && <p className="fl-ai-error" role="alert">{error}</p>}

          <div className="fl-ai-note">
            <Icon name="lock" size={14} />
            <p>
              {destination ? (
                <>Your key stays in this browser (or server session). Questions and the authorized document data you ask about are sent to <strong>{destination}</strong>.</>
              ) : (
                <>Your conversations stay local and nothing leaves your browser.</>
              )}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={busy} onClick={() => choose()}>Other providers</Button>
            {connection && <Button disabled={busy} onClick={() => setPage('chat')}>Cancel</Button>}
            <Button type="submit" variant="primary" disabled={busy}>
              {connection ? 'Save' : 'Connect'}
            </Button>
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
            <strong>Connected to {connection.provider.name}.</strong> Disconnecting clears the saved key while keeping your conversation history.
          </p>
          <Button disabled={busy} onClick={disconnect}>Disconnect</Button>
        </div>
      )}
    </section>
  )
}
