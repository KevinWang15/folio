import { msg } from '../i18n/messages.ts'
import { defaultProviders, type McpServerConfig, type ProviderPreset, type ProviderValues } from '@kevinwang15/byok-ai'
import { AI_CONFIG_PATH, type AiClientConfigResponse, type AiGatewayPublicConfig } from '#shared/ai.ts'
import { api, errorMessage } from '../api.ts'
import { compatibleModel } from './openai.ts'
import { endpointOf, validateEndpointUrl } from './probe.ts'

export interface AssistantProvider extends ProviderPreset {
  /** Where the browser sends requests, as shown to people: a host name. */
  destination: (values: ProviderValues) => string
  model: (values: ProviderValues) => string
  baseUrlOf: (values: ProviderValues) => string
  supportsOpenAiProbe?: boolean
}

/** Browser-direct custom OpenAI-compatible BYOK provider (OpenAI, OpenRouter, LiteLLM, Ollama, vLLM, etc.). */
const compatibleProvider: AssistantProvider = {
  id: 'compatible',
  get name() { return msg('OpenAI & compatible APIs') },
  get description() { return msg('OpenAI, OpenRouter, Ollama, or a custom endpoint') },
  defaultValues: { baseURL: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
  fields: [
    { name: 'baseURL', get label() { return msg('API base URL') }, type: 'url', placeholder: 'https://api.openai.com/v1', required: true },
    { name: 'apiKey', get label() { return msg('API key') }, type: 'password', get placeholder() { return msg('sk-... (optional for local models)') } },
    { name: 'model', get label() { return msg('Model ID') }, get placeholder() { return msg('gpt-4o-mini (leave blank to auto-detect)') }, required: false },
  ],
  validate: values => validateEndpointUrl(values.baseURL),
  createModel: values =>
    compatibleModel(values.baseURL, values.apiKey || 'local', values.model ?? ''),
  acceptsImages: true,
  destination: values => endpointOf(values.baseURL)?.host || msg('the configured endpoint'),
  model: values => values.model || msg('Custom model'),
  baseUrlOf: values => (values.baseURL ?? '').trim().replace(/\/+$/, ''),
  supportsOpenAiProbe: true,
}

const nativePresets: AssistantProvider[] = defaultProviders
  .filter(p => p.id === 'anthropic' || p.id === 'google')
  .map(p => ({
    ...p,
    name: p.id === 'anthropic' ? 'Anthropic Claude' : p.name,
    get description() { return p.id === 'anthropic' ? msg('Use your Anthropic API key') : msg('Use your Google AI Studio key') },
    destination: () => (p.id === 'anthropic' ? 'api.anthropic.com' : 'generativelanguage.googleapis.com'),
    model: values => values.model || p.defaultValues?.model || p.name,
    baseUrlOf: () => (p.id === 'anthropic' ? 'https://api.anthropic.com' : 'https://generativelanguage.googleapis.com'),
    supportsOpenAiProbe: false,
  }))

/** The provider id of the workspace gateway, whose keys also reach its MCP endpoint. */
export const GATEWAY_PROVIDER_ID = 'workspace-gateway'

/** The workspace's LLM gateway (the public `AI_GATEWAY_URL`), which the browser calls directly. */
function createGatewayProvider(gateway: AiGatewayPublicConfig): AssistantProvider {
  const host = endpointOf(gateway.url)?.host ?? gateway.url
  return {
    id: GATEWAY_PROVIDER_ID,
    name: gateway.name,
    get description() { return msg('Workspace gateway at {host}', { host }) },
    defaultValues: { baseURL: gateway.url, apiKey: '', model: gateway.models[0] ?? '' },
    fields: [
      { name: 'apiKey', get label() { return msg('Virtual API key') }, type: 'password', get placeholder() { return msg('Enter your gateway key') }, required: true },
      { name: 'model', get label() { return msg('Model ID') }, get placeholder() { return gateway.models[0] || msg('Auto-detect') }, required: false },
    ],
    validate: values => (!values.apiKey?.trim() ? msg('Enter your gateway API key.') : undefined),
    createModel: values =>
      compatibleModel(gateway.url, values.apiKey ?? '', values.model ?? gateway.models[0] ?? ''),
    acceptsImages: true,
    destination: () => host,
    model: values => values.model || gateway.models[0] || msg('Workspace model'),
    baseUrlOf: () => gateway.url.replace(/\/+$/, ''),
    supportsOpenAiProbe: true,
  }
}

export function createGatewayMcpServers(gateway: AiGatewayPublicConfig | null | undefined): McpServerConfig[] {
  if (!gateway?.mcpUrl) return []
  return [
    {
      id: GATEWAY_PROVIDER_ID,
      name: gateway.name,
      url: gateway.mcpUrl,
      headers: values => {
        const hdrs: Record<string, string> = {}
        if (values.apiKey) hdrs.Authorization = `Bearer ${values.apiKey}`
        return hdrs
      },
      prefixTools: false,
      optional: true,
    },
  ]
}

/** The workspace gateway this Folio offers, or null when it has none. */
export async function loadAiGateway(signal?: AbortSignal): Promise<AiGatewayPublicConfig | null> {
  return (await api<AiClientConfigResponse>(AI_CONFIG_PATH, { signal })).gateway
}

/** What to tell people when the workspace gateway's settings didn't load. */
export const aiSettingsFailure = (error: unknown) =>
  msg('Could not load Folio’s AI settings: {detail}', { detail: errorMessage(error, msg('Folio did not answer.')) })

export function buildAssistantProviders(gateway: AiGatewayPublicConfig | null | undefined): AssistantProvider[] {
  return gateway
    ? [createGatewayProvider(gateway), compatibleProvider, ...nativePresets]
    : [compatibleProvider, ...nativePresets]
}
