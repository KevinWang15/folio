import { createOpenAI } from '@ai-sdk/openai'
import type { ProviderPreset, ProviderValues } from '@kevinwang15/byok-ai'
import { AI_PROXY_BASE_PATH, type AiStatusResponse } from '#shared/ai.ts'

export interface AssistantProvider extends ProviderPreset {
  destination: (values: ProviderValues) => string | null
  model: (values: ProviderValues) => string
  featured?: boolean
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']
const endpointOf = (values: ProviderValues): URL | null => {
  try { return new URL(values.baseURL ?? '') } catch { return null }
}

/**
 * Custom OpenAI-compatible BYOK provider: runs directly in the browser against any HTTPS endpoint
 * or local model server (Ollama, LM Studio, LiteLLM, vLLM, OpenAI, OpenRouter, etc.).
 */
export const compatibleProvider: AssistantProvider = {
  id: 'compatible',
  name: 'OpenAI-Compatible Endpoint (BYOK)',
  description: 'Connect your own OpenAI, OpenRouter, LiteLLM, or localhost model endpoint (must allow browser CORS).',
  defaultValues: { baseURL: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
  fields: [
    { name: 'baseURL', label: 'API Base URL', type: 'url', placeholder: 'https://api.openai.com/v1', required: true },
    { name: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-... (optional for local models)' },
    { name: 'model', label: 'Model ID', placeholder: 'gpt-4o-mini', required: true },
  ],
  validate: values => {
    const url = endpointOf(values)
    if (!url) return 'Enter a valid API base URL.'
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) {
      return 'Use HTTPS, or HTTP for localhost.'
    }
    return undefined
  },
  createModel: values => createOpenAI({ apiKey: values.apiKey || 'local', baseURL: values.baseURL }).chat(values.model ?? ''),
  acceptsImages: true,
  destination: values => endpointOf(values)?.host || 'the configured endpoint',
  model: values => values.model || 'Custom model',
}

/**
 * Folio server-proxied provider: routes through `/api/ai/v1/chat/completions` using the
 * authenticated Folio session cookie so server-managed or Settings-saved API keys stay off the browser.
 */
export function createFolioServerProvider(modelLabel: string): AssistantProvider {
  const sameOriginFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, credentials: 'same-origin' })
  return {
    id: 'folio-server',
    name: 'Folio Workspace Model',
    description: `Uses the workspace-configured model (${modelLabel}) through your authenticated Folio session.`,
    defaultValues: {},
    fields: [],
    createModel: () =>
      createOpenAI({
        apiKey: 'folio-session',
        baseURL: `${window.location.origin}${AI_PROXY_BASE_PATH}`,
        fetch: sameOriginFetch,
      }).chat(modelLabel),
    acceptsImages: true,
    destination: () => `your Folio server (${window.location.host})`,
    model: () => modelLabel,
    featured: true,
  }
}

export function buildAssistantProviders(status: AiStatusResponse | null): AssistantProvider[] {
  if (status?.ready) {
    const modelName = status.userModel || status.serverModel || 'workspace-model'
    return [createFolioServerProvider(modelName), compatibleProvider]
  }
  return [compatibleProvider]
}
