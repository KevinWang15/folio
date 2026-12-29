import { msg, localizeError } from './i18n/messages.ts'
import { SESSION_PATH } from '#shared/session.ts'
import type { ErrorAnswer } from '#shared/errors.ts'
import { withBase } from './lib/base.ts'
import { appendQueryParam } from './lib/utils.ts'
import { runAsyncHook } from './plugins/registry.ts'

export const isAbortError = (err: unknown) => err instanceof Error && err.name === 'AbortError'

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorAnswer['code'] | 'unknown'

  constructor(status: number, body: Partial<ErrorAnswer>) {
    super(localizeError(body) ?? msg('Request failed ({status})', { status }))
    this.name = 'ApiError'
    this.status = status
    this.code = body.code ?? 'unknown'
  }
}

/** The error a failed response's parsed JSON body describes, or nothing when the body isn't Folio's error. */
export function errorAnswer(body: unknown): Partial<ErrorAnswer> {
  return typeof body === 'object' && body !== null ? body as Partial<ErrorAnswer> : {}
}

/**
 * What to tell people when a request or action fails: the error's own message (Folio's API errors are
 * already translated), or `fallback` when there is none. A network failure's message ("Failed to fetch")
 * says nothing useful, so it gets `fallback` too.
 */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && !(err instanceof TypeError) && err.message ? err.message : fallback
}

let sessionGeneration = 0
let seenCommit: string | null = null
const unauthorizedListeners = new Set<() => void>()
const updateListeners = new Set<() => void>()

/** Advances the session generation so any in-flight HTTP response from a prior user is dropped cleanly. */
export function endSession(): void {
  sessionGeneration += 1
}

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener)
  return () => { unauthorizedListeners.delete(listener) }
}

export function onAppUpdate(listener: () => void): () => void {
  updateListeners.add(listener)
  return () => { updateListeners.delete(listener) }
}

export async function rawFetch(path: string, options: RequestInit & { shareRef?: string } = {}): Promise<Response> {
  const { shareRef, ...init } = options
  if (shareRef) path = appendQueryParam(path, 'shareRef', shareRef)
  const response = await runAsyncHook('request.intercept', { path, init }, req =>
    fetch(withBase(req.path), { credentials: 'same-origin', ...req.init }))

  const commit = response.headers.get('x-app-commit')
  if (commit && commit !== 'local') {
    if (seenCommit && seenCommit !== commit) {
      for (const listener of updateListeners) listener()
    }
    seenCommit = commit
  }
  return response
}

export async function api<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    body?: unknown
    headers?: Record<string, string>
    shareRef?: string
    signal?: AbortSignal
    cache?: RequestCache
  } = {},
): Promise<T> {
  const startGen = sessionGeneration
  const headers: Record<string, string> = { ...options.headers }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const response = await rawFetch(path, {
    shareRef: options.shareRef,
    method: options.method ?? 'GET',
    headers,
    body,
    signal: options.signal,
    ...(options.cache && { cache: options.cache }),
  })
  function checkSession() {
    if (startGen !== sessionGeneration) {
      throw new DOMException('Session changed while request was in flight', 'AbortError')
    }
  }
  checkSession()
  if (!response.ok) {
    const parsed = errorAnswer(await response.json().catch(() => null))
    checkSession()
    if (response.status === 401 && parsed.code === 'signInRequired' && !path.startsWith(SESSION_PATH)) {
      for (const listener of unauthorizedListeners) listener()
    }
    throw new ApiError(response.status, parsed)
  }
  if (response.status === 204) return undefined as T
  const result = await response.json()
  checkSession()
  return result as T
}
