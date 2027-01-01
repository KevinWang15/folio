// The person's Ask AI connection, which Folio keeps on the server for a signed-in session
// (GET /api/ai/keys, shared/ai.ts), for the native part's Ask AI: the window reads it with its
// session and hands it over (ai.set), or says there is none (ai.clear). A connection to the
// workspace gateway takes the gateway's current address from GET /api/ai/config, as the site's
// Ask AI does (frontend/assistant/providers.ts).

/** The provider id of the workspace gateway (frontend/assistant/providers.ts GATEWAY_PROVIDER_ID). */
export const GATEWAY_PROVIDER_ID = 'workspace-gateway'

/** What `ai.set` takes from a stored key: { providerId, baseUrl, apiKey, model }, or null for none. */
export function connectionOf(key, gateway) {
  if (!key) return null
  if (key.providerId !== GATEWAY_PROVIDER_ID) {
    return { providerId: key.providerId, baseUrl: key.baseUrl, apiKey: key.apiKey, model: key.model }
  }
  // A key for a gateway this server no longer offers reaches nothing.
  if (!gateway) return null
  return {
    providerId: key.providerId,
    baseUrl: gateway.url.replace(/\/+$/, ''),
    apiKey: key.apiKey,
    model: key.model || gateway.models[0] || '',
  }
}

/**
 * The connection of whoever the window is signed in as: { connection } (null when they have none,
 * or may not use AI), or null when the window can't tell (signed out, or an administrator acting
 * as someone, whose connection isn't that person's): then the native part's stays as it is.
 */
export async function read({ api }) {
  const session = await api('GET', '/api/session')
  if (session.status !== 200) throw new Error(`reading the session: the server answered ${session.status}`)
  if (!session.json?.user || session.json.impersonator) return null
  const keys = await api('GET', '/api/ai/keys')
  if (keys.status === 403) return { connection: null }
  if (keys.status !== 200) throw new Error(`reading the AI connection: the server answered ${keys.status}`)
  const key = keys.json?.key ?? null
  if (key?.providerId !== GATEWAY_PROVIDER_ID) return { connection: connectionOf(key, null) }
  const config = await api('GET', '/api/ai/config')
  if (config.status !== 200) throw new Error(`reading the AI settings: the server answered ${config.status}`)
  return { connection: connectionOf(key, config.json?.gateway ?? null) }
}
