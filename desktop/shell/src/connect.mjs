// Finding the person's Folio server from what they type on the Connect page: an address (https:
// when it has no scheme), or the address of any page of it, copied from the browser. It is a
// Folio when its /health says so and its /api/session answers as Folio's does.
import { serverOf, serverUrl } from './policy.mjs'

/** Folio's base paths (backend/config.ts BASE_PATH). */
const BASE_PATH = /^(\/[A-Za-z0-9_-]+)*$/

/**
 * The servers an address may name, the most specific base path first: for
 * "example.com/folio/docs/1", https://example.com with the base paths /folio/docs/1, /folio/docs,
 * /folio and none. Empty when it isn't a web address.
 */
export function candidates(input) {
  const text = String(input ?? '').trim()
  if (text === '') return []
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return []
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hostname === '') return []
  const segments = url.pathname.split('/').filter(Boolean)
  const servers = []
  for (let n = segments.length; n >= 0; n--) {
    const base = segments.slice(0, n).map(s => `/${s}`).join('')
    if (BASE_PATH.test(base)) servers.push(serverOf(`${url.origin}${base}`))
  }
  return servers
}

/** Whether a /api/session answer is Folio's (shared/session.ts Session). */
export function isFolioSession(session) {
  return session !== null && typeof session === 'object' && 'user' in session
    && Array.isArray(session.abilities?.global) && Array.isArray(session.searchTypes)
    && typeof session.oidcEnabled === 'boolean'
}

const messageOf = error => (error instanceof Error ? error.message : String(error))

/**
 * Finds the server `input` names. `getJson(url)` fetches a JSON answer: { url, status, json } (the
 * address it ended at, after redirects; json null when it isn't JSON or isn't a 2xx), and throws
 * when nothing answers. Answers { server }, or { error: 'invalid' | 'unreachable' | 'notFolio', detail? }.
 */
export async function find(input, getJson) {
  const servers = candidates(input)
  if (servers.length === 0) return { error: 'invalid' }
  for (const [i, candidate] of servers.entries()) {
    let health
    try {
      health = await getJson(serverUrl(candidate, '/health'))
    } catch (error) {
      health = { error: messageOf(error) }
    }
    // Nothing answers at this origin, under any base path. A proxy answering for it (407) or a
    // gateway in front of nothing (5xx) isn't the server either.
    if (health.error !== undefined || health.status === 407 || health.status >= 500) {
      return i === 0 ? { error: 'unreachable', detail: health.error ?? `HTTP ${health.status}` } : { error: 'notFolio' }
    }
    if (health.json?.status !== 'ok' || !health.url.endsWith('/health')) continue
    // Where /health really is, when the server redirected there (http to https, say).
    const server = serverOf(health.url.slice(0, -'/health'.length))
    let session
    try {
      session = await getJson(serverUrl(server, '/api/session'))
    } catch (error) {
      return { error: 'unreachable', detail: messageOf(error) }
    }
    if (isFolioSession(session.json)) return { server }
  }
  return { error: 'notFolio' }
}
