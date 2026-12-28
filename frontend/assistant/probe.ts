import { msg } from '../i18n/messages.ts'
import { needsResponses } from './openai.ts'

export type KeyProblem =
  | { problem: 'unreachable' | 'timeout' | 'emptyList' | 'rejected' | 'noModel' | 'budget' | 'rateLimited' | 'unreadable'; detail?: string }
  | { problem: 'invalidEndpoint'; message: string; detail?: never }
  | { problem: 'status'; status: number; detail?: string }

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const NOT_CHAT = /image|dall-e|imagen|flux|seedream|video|veo|sora|kling|embed|rerank|whisper|tts|transcribe|speech|moderation|ocr/i
const MAX_MODEL_TRIES = 6

const REFUSALS: Record<string, 'noModel' | 'rejected' | 'budget'> = {
  model_blocked: 'noModel',
  provider_blocked: 'noModel',
  access_blocked: 'rejected',
  budget_exceeded: 'budget',
  policy_budget_exceeded: 'budget',
}

export function endpointOf(raw: string | undefined): URL | null {
  try {
    return raw ? new URL(raw.trim()) : null
  } catch {
    return null
  }
}

export function validateEndpointUrl(raw: string | undefined): string | undefined {
  const url = endpointOf(raw)
  if (!url) return msg('Enter a valid API base URL.')
  if (url.username || url.password) return msg('Remove embedded credentials from the API base URL.')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    return msg('Use HTTPS for this API. HTTP is only allowed for localhost.')
  }
  return undefined
}

function gatewayErrorDetail(body: unknown, apiKey: string): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const record = body as Record<string, unknown>
  const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : undefined
  const raw =
    typeof nested?.message === 'string'
      ? nested.message
      : typeof record.message === 'string'
        ? record.message
        : typeof record.error === 'string'
          ? record.error
          : undefined
  if (!raw) return undefined
  const secret = apiKey.trim()
  const redacted = secret ? raw.replaceAll(secret, '[redacted]') : raw
  let text = redacted.replace(/\s+/g, ' ').trim()
  if (!text || /^<!doctype\b|^<html\b/i.test(text)) return undefined
  if (text.length > 400) text = `${text.slice(0, 399).trimEnd()}…`
  return text || undefined
}

export function formatKeyProblem(problem: KeyProblem, host: string): string {
  switch (problem.problem) {
    case 'invalidEndpoint': return problem.message
    case 'timeout': return msg('{host} took too long to respond. Try again.', { host })
    case 'emptyList': return msg('No chat models were listed. Enter a model ID manually.')
    case 'unreachable': return msg('Could not reach {host} from your browser (check URL and CORS settings).', { host })
    case 'rejected': return msg('The API key was rejected by {host}.', { host })
    case 'budget': return msg('This key has exceeded its budget at {host}.', { host })
    case 'rateLimited': return msg('{host} rate-limited this request. Please try again shortly.', { host })
    case 'noModel': return msg('No compatible chat model with tool support answered for this key at {host}.', { host })
    case 'unreadable': return msg('{host} returned an unexpected response. Check the API base URL.', { host })
    case 'status': return msg('{host} returned HTTP {status}.', { host, status: problem.status })
  }
}

const ping = { name: 'ping', description: 'Connectivity check', parameters: { type: 'object', properties: {} } }

function probeRequest(model: string) {
  if (needsResponses(model)) {
    return {
      path: 'responses',
      body: {
        model, store: false, max_output_tokens: 32,
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'ping' }] }],
        tools: [{ type: 'function', ...ping }],
      },
    }
  }
  return {
    path: 'chat/completions',
    body: {
      model, max_tokens: 16,
      messages: [{ role: 'user', content: 'ping' }],
      tools: [{ type: 'function', function: ping }],
    },
  }
}

// Keep probes independent of the UI. Automatic fallbacks and background key loading
// must not produce a separate notification for every attempt.
async function requestProvider(
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal | undefined,
  probe?: ReturnType<typeof probeRequest>,
): Promise<{ body: Record<string, unknown> } | KeyProblem> {
  const message = validateEndpointUrl(baseUrl)
  if (message) return { problem: 'invalidEndpoint', message }

  const cleanBase = baseUrl.trim().replace(/\/+$/, '')
  const headers: Record<string, string> = {}
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
  if (probe) headers['Content-Type'] = 'application/json'

  let response: Response
  let body: unknown
  try {
    signal?.throwIfAborted()
    response = await fetch(`${cleanBase}/${probe?.path ?? 'models'}`, {
      method: probe ? 'POST' : 'GET',
      headers,
      body: probe ? JSON.stringify(probe.body) : undefined,
      signal,
    })
    // Even an HTML or empty error response has a useful HTTP status.
    body = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return null
      throw error
    })
  } catch (error) {
    const reason: unknown = signal?.aborted ? signal.reason : error
    return { problem: reason instanceof Error && reason.name === 'TimeoutError' ? 'timeout' : 'unreachable' }
  }

  const record = body && typeof body === 'object' ? body as Record<string, unknown> : null
  if (!response.ok) {
    const detail = gatewayErrorDetail(body, apiKey)
    if (response.status === 401) return { problem: 'rejected', detail }
    if (response.status === 402) return { problem: 'budget', detail }
    if (response.status === 429) return { problem: 'rateLimited', detail }
    if (typeof record?.type === 'string' && Object.hasOwn(REFUSALS, record.type)) {
      return { problem: REFUSALS[record.type], detail }
    }
    return { problem: 'status', status: response.status, detail }
  }
  return record ? { body: record } : { problem: 'unreadable' }
}

async function tryModel(baseUrl: string, apiKey: string, model: string, signal?: AbortSignal): Promise<KeyProblem | undefined> {
  const probe = probeRequest(model)
  const result = await requestProvider(baseUrl, apiKey, signal, probe)
  if ('problem' in result) return result
  const output = probe.path === 'responses' ? result.body.output : result.body.choices
  if (result.body.status === 'failed' || !Array.isArray(output)) {
    return { problem: 'unreadable', detail: gatewayErrorDetail(result.body, apiKey) }
  }
  return undefined
}

export async function listedModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<{ models: string[] } | KeyProblem> {
  const result = await requestProvider(baseUrl, apiKey, signal)
  if ('problem' in result) return result
  const { data } = result.body
  if (!Array.isArray(data)) return { problem: 'unreadable' }
  const ids = new Set<string>()
  for (const item of data) {
    if (typeof item?.id === 'string' && item.id.trim()) ids.add(item.id.trim())
  }
  if (data.length && !ids.size) return { problem: 'unreadable' }
  const chat = [...ids].filter(id => !NOT_CHAT.test(id))
  if (!chat.length) return { problem: 'emptyList' }
  return { models: [...chat.filter(id => !id.includes('/')), ...chat.filter(id => id.includes('/'))] }
}

export async function findModel({
  baseUrl,
  apiKey,
  preferredModels = [],
  signal,
}: {
  baseUrl: string
  apiKey: string
  preferredModels?: readonly string[]
  signal?: AbortSignal
}): Promise<{ model: string } | KeyProblem> {
  const initial = preferredModels.map(m => m.trim()).filter(Boolean)
  let first: KeyProblem | undefined
  if (initial.length) {
    first = await tryModel(baseUrl, apiKey, initial[0], signal)
    if (!first) return { model: initial[0] }
    if (first.problem !== 'noModel' && first.problem !== 'status') return first
  }

  const discovered = await listedModels(baseUrl, apiKey, signal)
  // Some compatible APIs support completions but do not implement /models.
  // Preserve the original completion error and any explicit fallback candidates.
  if ('problem' in discovered && (!first || discovered.problem === 'timeout')) return discovered
  const candidates = new Set([...initial.slice(1), ...('models' in discovered ? discovered.models : [])])
  if (initial.length) candidates.delete(initial[0])
  let attempts = first ? 1 : 0
  for (const model of candidates) {
    if (signal?.aborted || attempts++ >= MAX_MODEL_TRIES) break
    const error = await tryModel(baseUrl, apiKey, model, signal)
    if (!error) return { model }
    if (error.problem !== 'noModel' && error.problem !== 'status') return error
    first ??= error
  }
  return first ?? { problem: 'noModel' }
}
