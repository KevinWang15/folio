// Where an address opens. The window keeps to the person's Folio server: its origin, under its base
// path. Of the paths there, Folio's pages stay in the window, and Folio's files (the API,
// attachments, Help as Markdown) never replace the page: the window downloads them with its session,
// which a browser wouldn't have. The rule and its lists are shared/sitePaths.ts's
// folioPathKind(), exported to site-paths.json. The identity provider's pages stay in the window
// while a sign-in is in progress (from the server's /oauth/login until the window is back on a page
// of the server). Every other web or mail address opens in the default browser, and no other scheme
// goes anywhere.
import { createRequire } from 'node:module'

const { pages: PAGE_SEGMENTS, files: FILE_SEGMENTS, signIn: SIGN_IN_PATH } = createRequire(import.meta.url)('./site-paths.json')

/**
 * A server from its address: its origin and base path, without a trailing slash
 * ("https://folio.example.com" → base "", "https://example.com/folio/" → base "/folio").
 */
export function serverOf(address) {
  const url = new URL(address)
  return { origin: url.origin, base: url.pathname.replace(/\/+$/, '') }
}

/** The address a server is kept under (config.json `server`): origin and base path. */
export const serverAddress = server => `${server.origin}${server.base}`

/** The server's address for one of its paths ("/docs/1" → "https://example.com/folio/docs/1"). */
export function serverUrl(server, path = '/') {
  const safe = typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/'
  return `${server.origin}${server.base}${safe}`
}

/** `address` under the server's base path, with its query and hash ("" for the base itself), or null when it isn't under it. */
function underBase(server, address) {
  let url
  try {
    url = new URL(address)
  } catch {
    return null
  }
  // A blob: or filesystem: address has its creator's origin, but isn't the server's.
  if (!/^https?:$/.test(url.protocol) || url.origin !== server.origin) return null
  if (server.base !== '' && url.pathname !== server.base && !url.pathname.startsWith(`${server.base}/`)) return null
  return `${url.pathname.slice(server.base.length)}${url.search}${url.hash}`
}

/** shared/sitePaths.ts folioPathKind(): 'page', 'file' or null for a path under the base path. */
function folioPathKind(path) {
  const segments = (path.split(/[?#]/, 1)[0] ?? '').split('/').slice(1)
  const first = segments[0] ?? ''
  if (first === '') return segments.length <= 1 ? 'page' : null
  if (FILE_SEGMENTS.includes(first)) return 'file'
  if (!PAGE_SEGMENTS.includes(first)) return null
  return segments.at(-1).includes('.') ? 'file' : 'page'
}

/** What `address` is of the server's: 'page', 'file', or null when it isn't Folio's. */
export function kindOf(server, address) {
  const path = underBase(server, address)
  return path === null ? null : folioPathKind(path)
}

/** Whether `address` is one of the server's pages. */
export const isPage = (server, address) => kindOf(server, address) === 'page'

/** A page's path on the server, with its query and hash ("/" for the base), for comparing where the window is; null for anything else. */
export function pagePath(server, address) {
  if (!isPage(server, address)) return null
  const path = underBase(server, address)
  return path === '' || /^[?#]/.test(path) ? `/${path}` : path
}

/** What the default browser is handed: web pages and mail. */
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:'])

export const opensExternally = address => EXTERNAL_SCHEMES.has(protocolOf(address))

/** Whether loading `address` starts a sign-in: the server's /oauth/login sends the window to its identity provider. */
export function startsSignIn(server, address) {
  const path = pagePath(server, address)
  return path !== null && path.split(/[?#]/, 1)[0] === SIGN_IN_PATH
}

/** Whether loading `address` is back on the server after a sign-in (its /oauth/ pages are still part of it). */
export function endsSignIn(server, address) {
  const path = pagePath(server, address)
  return path !== null && !path.startsWith('/oauth/')
}

/**
 * What to do with a navigation of the window itself (a link without a target, a form, a script
 * setting location):
 * - 'allow': stays in the window: the server's pages, and any web page during a sign-in, as the
 *   identity provider's are.
 * - 'download': one of the server's files, which the window saves with its session instead.
 * - 'external': opens in the default browser instead.
 * - 'deny': nothing (a scheme the browser shouldn't be handed).
 */
export function navigation(server, to, { signingIn = false } = {}) {
  const kind = kindOf(server, to)
  if (kind === 'page') return 'allow'
  if (kind === 'file') return 'download'
  if (signingIn && /^https?:/.test(to)) return 'allow'
  return opensExternally(to) ? 'external' : 'deny'
}

/**
 * What to do with a new window (`target=_blank`, `window.open`): the server's pages open in the app;
 * its files download with the window's session (a browser would have none); the rest opens in the
 * browser.
 */
export function popup(server, to) {
  return navigation(server, to)
}

function protocolOf(address) {
  try {
    return new URL(address).protocol
  } catch {
    return ''
  }
}
