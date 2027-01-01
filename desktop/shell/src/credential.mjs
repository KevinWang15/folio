// The desktop token: a personal access token the window makes with its signed-in session for the
// native part (desktop/native: the menu bar or tray, the search box and its Ask AI), which can't
// use the session's cookie. It is named after this computer, so the person sees it, and can
// revoke it, in Settings → Access tokens. It only reads: what the search box, its Ask AI and the
// tray show. It lasts 90 days and is replaced in its last 30 while the window is signed in. The
// same session that signs out revokes it.
//
// Everything here goes through `api(method, path, body)`, the server's API with the window's
// session: { status, json }.

export const PERMISSIONS = Object.freeze({
  // The search box's Organizations section (search finds organizations only with access:read).
  access: 'read',
  comments: 'read',
  docs: 'read',
  favorites: 'read',
  notifications: 'read',
  // The person's language, which the native part speaks.
  settings: 'read',
  spaces: 'read',
  versions: 'read',
})

const DAY = 24 * 60 * 60 * 1000
export const LIFETIME_DAYS = 90
export const RENEW_DAYS = 30
/** Folio's limit on a token's name (backend/tokens/routes.ts). */
const NAME_MAX = 100

const APP_NAMES = { windows: 'Folio for Windows', macos: 'Folio for Mac' }

/** "Folio for Windows (DESKTOP-1)", within Folio's 100 characters. */
export function tokenName(platform, host) {
  const prefix = APP_NAMES[platform]
  const name = (host || '').trim().slice(0, NAME_MAX - prefix.length - 3)
  return name ? `${prefix} (${name})` : prefix
}

export function tokenDescription(platform, host) {
  return `Used by ${APP_NAMES[platform]} on ${host || 'this computer'}: its search box, Ask AI and notifications. `
    + 'The app makes and renews it while you are signed in there, and removes it when you sign out of the app.'
}

export function samePermissions(a, b) {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])
  return [...keys].every(key => (a ?? {})[key] === (b ?? {})[key])
}

/**
 * Whether the native part's token is still good for a while: valid, this person's, with the
 * permissions asked for now, and not near its end.
 */
export function current(status, username, now) {
  if (!status || !status.valid || status.username?.toLowerCase() !== username.toLowerCase()) return false
  if (!samePermissions(status.permissions, PERMISSIONS)) return false
  if (status.expiresAt === null || status.expiresAt === undefined) return true
  return Date.parse(status.expiresAt) - now > RENEW_DAYS * DAY
}

async function expect(promise, what, ...ok) {
  const answer = await promise
  if (!ok.includes(answer.status)) {
    const code = answer.json?.code ? ` (${answer.json.code})` : ''
    throw new Error(`${what}: the server answered ${answer.status}${code}`)
  }
  return answer.json
}

/**
 * Makes sure the native part has a good token for whoever the window is signed in as. Answers what
 * to hand it ({ secret, tokenId, username, expiresAt, permissions }), or null when nothing is to be
 * done: signed out, acting as someone else, or its token is still good. A token of the same name
 * (this computer's earlier one) is revoked first, as a token's end can't be moved. Callers run one
 * at a time (main.mjs).
 */
export async function sync({ api, status, platform, host, now = Date.now() }) {
  const session = await expect(api('GET', '/api/session'), 'reading the session', 200)
  const user = session?.user
  // Signed out, or an administrator acting as someone: their desktop is theirs, not that person's.
  if (!user || session.impersonator) return null
  if (current(status, user.username, now)) return null

  const name = tokenName(platform, host)
  const { tokens } = await expect(api('GET', '/api/tokens'), 'listing tokens', 200)
  for (const token of tokens.filter(t => t.name.toLowerCase() === name.toLowerCase())) {
    await expect(api('DELETE', `/api/tokens/${encodeURIComponent(token.id)}`), 'replacing the desktop token', 204, 404)
  }
  const body = { name, description: tokenDescription(platform, host), permissions: PERMISSIONS, expiresInDays: LIFETIME_DAYS }
  const made = await expect(api('POST', '/api/tokens', body), 'making the desktop token', 201)
  return { secret: made.secret, tokenId: made.token.id, username: user.username, expiresAt: made.token.expiresAt, permissions: PERMISSIONS }
}

/**
 * Revokes a token of the native part's with the window's session: 'revoked' (or gone already), or
 * 'signedOut' when the window has no session to do it with (the caller keeps it for later). An
 * administrator acting as someone stops first: the token is theirs, not that person's.
 */
export async function revoke({ api, tokenId }) {
  const session = await expect(api('GET', '/api/session'), 'reading the session', 200)
  if (!session?.user) return 'signedOut'
  if (session.impersonator) await expect(api('DELETE', '/api/session/impersonation'), 'stopping acting as someone', 200)
  const answer = await api('DELETE', `/api/tokens/${encodeURIComponent(tokenId)}`)
  if (answer.status === 204 || answer.status === 404) return 'revoked'
  if (answer.status === 401) return 'signedOut'
  throw new Error(`revoking the desktop token: the server answered ${answer.status}`)
}
