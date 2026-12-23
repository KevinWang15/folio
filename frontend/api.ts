import type { ErrorAnswer } from '#shared/errors.ts'
import { hasHooks, runAsyncHook } from './plugins/registry.ts'

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorAnswer['code'] | 'unknown'
  readonly detail?: string

  constructor(status: number, body: Partial<ErrorAnswer>) {
    super(body.error ?? `Request failed (${status})`)
    this.name = 'ApiError'
    this.status = status
    this.code = body.code ?? 'unknown'
    this.detail = body.detail
  }
}

export async function rawFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const exec = (req: { path: string; init: RequestInit }) =>
    fetch(req.path, { credentials: 'same-origin', ...req.init })
  if (!hasHooks('request.intercept')) return exec({ path, init })
  return runAsyncHook('request.intercept', { path, init }, exec)
}

export async function api<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    body?: unknown
    headers?: Record<string, string>
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...options.headers }
  let body: BodyInit | undefined
  if (options.body !== undefined) {
    if (options.body instanceof Blob || options.body instanceof ArrayBuffer || typeof options.body === 'string') {
      body = options.body
    } else {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
  }
  const response = await rawFetch(path, {
    method: options.method ?? 'GET',
    headers,
    body,
    signal: options.signal,
  })
  if (!response.ok) {
    const parsed = (await response.json().catch(() => ({}))) as Partial<ErrorAnswer>
    throw new ApiError(response.status, parsed)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}
