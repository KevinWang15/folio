import { createOpenAI } from '@ai-sdk/openai'
import { defaultProviders, type McpServerConfig, type ProviderPreset, type ProviderValues } from '@kevinwang15/byok-ai'
import type { AiGatewayPublicConfig } from '#shared/ai.ts'
import { endpointOf, validateEndpointUrl } from './probe.ts'

export { endpointOf, findModel, formatKeyProblem, listedModels, type KeyProblem } from './probe.ts'

export interface AssistantProvider extends ProviderPreset {
  destination: (values: ProviderValues) => string | null
  model: (values: ProviderValues) => string
  baseUrlOf: (values: ProviderValues) => string
  supportsOpenAiProbe?: boolean
}

/** Browser-direct custom OpenAI-compatible BYOK provider (OpenAI, OpenRouter, LiteLLM, Ollama, vLLM, etc.). */
const compatibleProvider: AssistantProvider = {
  id: 'compatible',
  name: 'OpenAI & compatible APIs',
  description: 'OpenAI, OpenRouter, Ollama, or a custom endpoint',
  defaultValues: { baseURL: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
  fields: [
    { name: 'baseURL', label: 'API Base URL', type: 'url', placeholder: 'https://api.openai.com/v1', required: true },
    { name: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-... (optional for local models)' },
    { name: 'model', label: 'Model ID', placeholder: 'gpt-4o-mini (leave blank to auto-detect)', required: false },
  ],
  validate: values => validateEndpointUrl(values.baseURL),
  createModel: values =>
    createOpenAI({ apiKey: values.apiKey || 'local', baseURL: values.baseURL }).chat(values.model ?? ''),
  acceptsImages: true,
  destination: values => endpointOf(values.baseURL)?.host || 'the configured endpoint',
  model: values => values.model || 'Custom model',
  baseUrlOf: values => (values.baseURL ?? '').trim().replace(/\/+$/, ''),
  supportsOpenAiProbe: true,
}

const nativePresets: AssistantProvider[] = defaultProviders
  .filter(p => p.id === 'anthropic' || p.id === 'google')
  .map(p => ({
    ...p,
    name: p.id === 'anthropic' ? 'Anthropic Claude' : p.name,
    description: p.id === 'anthropic' ? 'Use your Anthropic API key' : 'Use your Google AI Studio key',
    destination: () => (p.id === 'anthropic' ? 'api.anthropic.com' : 'generativelanguage.googleapis.com'),
    model: values => values.model || p.defaultValues?.model || p.name,
    baseUrlOf: () => (p.id === 'anthropic' ? 'https://api.anthropic.com' : 'https://generativelanguage.googleapis.com'),
    supportsOpenAiProbe: false,
  }))

/** Optional workspace LLM gateway preset (configured via public `AI_GATEWAY_URL`, zero server proxy). */
function createGatewayProvider(gateway: AiGatewayPublicConfig): AssistantProvider {
  const host = endpointOf(gateway.url)?.host ?? gateway.url
  return {
    id: 'workspace-gateway',
    name: gateway.name,
    description: `Workspace gateway at ${host}`,
    defaultValues: { baseURL: gateway.url, apiKey: '', model: gateway.models[0] ?? '' },
    fields: [
      { name: 'apiKey', label: 'Virtual API Key', type: 'password', placeholder: 'Enter your gateway key', required: true },
      { name: 'model', label: 'Model ID', placeholder: gateway.models[0] || 'Auto-detect', required: false },
    ],
    validate: values => (!values.apiKey?.trim() ? 'Enter your gateway API key.' : undefined),
    createModel: values =>
      createOpenAI({ apiKey: values.apiKey ?? '', baseURL: gateway.url }).chat(values.model ?? gateway.models[0] ?? ''),
    acceptsImages: true,
    destination: () => host,
    model: values => values.model || gateway.models[0] || 'Workspace model',
    baseUrlOf: () => gateway.url.replace(/\/+$/, ''),
    supportsOpenAiProbe: true,
  }
}

export function createGatewayMcpServers(gateway: AiGatewayPublicConfig | null | undefined): McpServerConfig[] {
  if (!gateway?.mcpUrl) return []
  return [
    {
      id: 'workspace-gateway',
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

export function buildAssistantProviders(gateway: AiGatewayPublicConfig | null | undefined): AssistantProvider[] {
  return gateway
    ? [createGatewayProvider(gateway), compatibleProvider, ...nativePresets]
    : [compatibleProvider, ...nativePresets]
}
