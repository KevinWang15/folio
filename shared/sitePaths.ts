/**
 * Which paths of its host are Folio's, for the desktop app (desktop/): the first segments of what the server
 * answers, under its base path. The host may serve other things beside Folio, so the app's window keeps
 * Folio's pages, hands Folio's files to the browser or a download instead of showing them in place of the
 * app, and opens everything else in the browser. The app reads these lists from the copies
 * `npm run desktop:export` writes; tests/desktop-exports.test.ts checks they are current, and that they
 * match the app's routes, the server's routes and the files it serves.
 */

/**
 * First segments of Folio's pages: the app's routes (frontend/App.tsx, with Help), and signing in through
 * the server (/oauth/login and its callback). Home is the root, ''. Routes a plugin adds aren't here.
 */
export const PAGE_SEGMENTS = [
  'admin', 'ask', 'docs', 'help', 'invitations', 'login', 'notifications', 'oauth', 'p', 'permissions', 'plugins',
  's', 'settings', 'signup', 'spaces', 'trash',
] as const

/**
 * First segments of what the server answers that isn't a page: the API (files on pages included), the MCP
 * server, health, Help for LLMs, live collaboration's WebSockets (/ws/docs/:id), the built assets and
 * public/'s files.
 */
export const FILE_SEGMENTS = [
  'api', 'assets', 'health', 'llms-full.txt', 'llms.txt', 'mcp', 'notification-icon.png', 'sw.js', 'ws',
] as const

export type FolioPathKind = 'page' | 'file'

const segmentsOf = (path: string) => (path.split(/[?#]/, 1)[0] ?? '').split('/').slice(1)

/**
 * What `path` (under the base path, starting with `/`, with or without its query and hash) is of Folio's: a
 * page, a file, or null when it isn't Folio's. Under a page's segment, a last segment with a dot is a file,
 * as the server answers it (Help's pages as Markdown, its images and downloads).
 */
export function folioPathKind(path: string): FolioPathKind | null {
  const segments = segmentsOf(path)
  const first = segments[0] ?? ''
  if (first === '') return segments.length <= 1 ? 'page' : null
  if ((FILE_SEGMENTS as readonly string[]).includes(first)) return 'file'
  if (!(PAGE_SEGMENTS as readonly string[]).includes(first)) return null
  return segments.at(-1)?.includes('.') ? 'file' : 'page'
}
