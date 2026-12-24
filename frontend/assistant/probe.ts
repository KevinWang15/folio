export type KeyProblem =
  | { problem: 'unreachable' | 'rejected' | 'noModel' | 'budget' | 'rateLimited' | 'unreadable'; detail?: string }
  | { problem: 'status'; status: number; detail?: string }

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const NOT_CHAT = /image|dall-e|imagen|flux|seedream|video|veo|sora|kling|embed|rerank|whisper|tts|transcribe|speech|moderation|ocr/i
const MAX_MODEL_TRIES = 6

const REFUSALS: Record<string, Exclude<KeyProblem, { problem: 'status' }>['problem']> = {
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
  if (!url) return 'Enter a valid API base URL.'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    return 'Use HTTPS, or HTTP for localhost.'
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
  let text = raw.replace(/\s+/g, ' ').trim()
  if (!text || /^<!doctype\b|^<html\b/i.test(text)) return undefined
  const secret = apiKey.trim()
  if (secret.length >= 6 && text.includes(secret)) text = text.split(secret).join('[redacted]')
  if (text.length > 400) text = `${text.slice(0, 399).trimEnd()}…`
  return text || undefined
}

export function formatKeyProblem(problem: KeyProblem, host: string): string {
  switch (problem.problem) {
    case 'unreachable': return `Could not reach ${host} from your browser (check URL and CORS settings).`
    case 'rejected': return `The API key was rejected by ${host}.`
    case 'budget': return `This key has exceeded its budget at ${host}.`
    case 'rateLimited': return `${host} rate-limited the probe request. Please try again shortly.`
    case 'noModel': return `No compatible chat model with tool support answered for this key at ${host}.`
    case 'unreadable': return `${host} returned an unexpected non-OpenAI response.`
    case 'status': return `${host} returned HTTP ${problem.status}.`
  }
}

const probeBody = (model: string) => ({
  model,
  messages: [{ role: 'user', content: 'ping' }],
  max_tokens: 16,
  tools: [{ type: 'function', function: { name: 'ping', description: 'Connectivity check', parameters: { type: 'object', properties: {} } } }],
})

async function tryModel(baseUrl: string, apiKey: string, model: string, signal?: AbortSignal): Promise<KeyProblem | undefined> {
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`

  let response: Response
  try {
    response = await fetch(`${cleanBase}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(probeBody(model)),
      signal,
    })
  } catch {
    return { problem: 'unreachable' }
  }

  const body = (await response.json().catch(() => null)) as { type?: unknown; choices?: unknown; error?: unknown; message?: unknown } | null
  const detail = gatewayErrorDetail(body, apiKey)
  const extra = detail ? { detail } : {}
  if (response.status === 401) return { problem: 'rejected', ...extra }
  if (response.status === 402) return { problem: 'budget', ...extra }
  if (response.status === 429) return { problem: 'rateLimited', ...extra }
  const refused = typeof body?.type === 'string' ? REFUSALS[body.type] : undefined
  if (!response.ok) return refused ? { problem: refused, ...extra } : { problem: 'status', status: response.status, ...extra }
  if (!Array.isArray(body?.choices)) return { problem: 'unreadable' }
  return undefined
}

export async function listedModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '')
    const headers: Record<string, string> = {}
    if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
    const response = await fetch(`${cleanBase}/models`, { headers, signal })
    const body = (await response.json()) as { data?: { id?: unknown }[] }
    const ids = (body.data ?? []).flatMap(item =>
      typeof item.id === 'string' && !NOT_CHAT.test(item.id) ? [item.id] : [],
    )
    return [...ids.filter(id => !id.includes('/')), ...ids.filter(id => id.includes('/'))]
  } catch {
    return []
  }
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
  if (initial.length > 0) {
    const first = await tryModel(baseUrl, apiKey, initial[0], signal)
    if (!first) return { model: initial[0] }
    if (first.problem !== 'noModel' && first.problem !== 'status') return first
    const discovered = await listedModels(baseUrl, apiKey, signal)
    const rest = [...new Set([...initial.slice(1), ...discovered])].slice(0, MAX_MODEL_TRIES - 1)
    for (const candidate of rest) {
      if (signal?.aborted) break
      if (!(await tryModel(baseUrl, apiKey, candidate, signal))) return { model: candidate }
    }
    return first
  }

  const discovered = (await listedModels(baseUrl, apiKey, signal)).slice(0, MAX_MODEL_TRIES)
  if (discovered.length === 0) return { problem: 'noModel' }
  let firstErr: KeyProblem = { problem: 'noModel' }
  for (let i = 0; i < discovered.length; i++) {
    if (signal?.aborted) break
    const err = await tryModel(baseUrl, apiKey, discovered[i], signal)
    if (!err) return { model: discovered[i] }
    if (i === 0) firstErr = err
    if (err.problem !== 'noModel' && err.problem !== 'status') return err
  }
  return firstErr
}
