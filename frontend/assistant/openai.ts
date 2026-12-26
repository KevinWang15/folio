import { createOpenAI, openaiModelCapabilities } from '@ai-sdk/openai'
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai'

// Folio always supplies function tools. Some reasoning models cannot combine them
// with Chat Completions. Keep unknown, third-party model IDs on the compatible API.
export function needsResponses(model: string): boolean {
  const endpoints = openaiModelCapabilities(model)?.endpoints
  if (!endpoints?.responses?.capabilities.tools.usage) return false
  const chat = endpoints.chat?.capabilities
  return !chat || (!chat.tools.withReasoning && chat.reasoning.efforts?.includes('none') === false)
}

export function compatibleModel(baseURL: string, apiKey: string, model: string) {
  const client = createOpenAI({ apiKey, baseURL })
  if (!needsResponses(model)) return client.chat(model)
  return wrapLanguageModel({
    model: client.responses(model),
    middleware: defaultSettingsMiddleware({ settings: { providerOptions: { openai: { store: false } } } }),
  })
}
