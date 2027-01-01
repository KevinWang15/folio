/**
 * Folio Help: the Markdown pages in docs/help/, read by the app (frontend/help/, bundled by Vite) and by
 * the server (backend/help/, read from disk), which also serves them as plain Markdown for LLMs and scripts.
 *
 *   /help                    the first page (docs/help/index.md), in the app
 *   /help/<slug>             a page in the app: docs/help/<slug>.md, or <slug>/index.md
 *   /help/<slug>.md          the page as Markdown, links absolute; also what /help/<slug> answers without
 *                            Accept: text/html
 *   /help/images/<file>      the images pages show (docs/help/images/)
 *   /help/files/<file>       files pages offer to download (built into public/help/files/)
 *   /llms.txt                an index of every page (llmstxt.org)
 *   /llms-full.txt           every page in one file
 *
 * Front matter: `title`, `section` (the sidebar group), `order` (sorts pages, and sections by their first
 * page), `summary` (the lead under the title and the llms.txt line), and optionally `navTitle` (a shorter
 * sidebar label) and `draft: true` (left out everywhere). /docs/<id> is where Folio opens a document, which
 * is why Help lives at /help.
 *
 * In a page, a paragraph of nothing but links shows them as buttons, the first one the main one. The link
 * `folio://connect` opens the desktop app's Connect page with this server's address filled in.
 */
import { Lexer, type Token, type Tokens } from 'marked'
import { resolveRelativePath } from './paths.ts'
import { MCP_PATH } from './tokens.ts'

export const HELP_PATH = '/help'
export const HELP_IMAGES_PATH = '/help/images/'
const HELP_FILES_PATH = '/help/files/'
export const LLMS_PATH = '/llms.txt'
export const LLMS_FULL_PATH = '/llms-full.txt'
const PLUGIN_HARNESS_PATH = `${HELP_FILES_PATH}folio-plugin.mjs`
/** The desktop app's link to its Connect page; Help adds this server's address (desktopConnectUrl). */
const DESKTOP_CONNECT_LINK = 'folio://connect'
export const desktopConnectUrl = (site: string) => `${DESKTOP_CONNECT_LINK}?server=${encodeURIComponent(site)}`
const HELP_TITLE = 'Folio Help'
const HELP_DESCRIPTION = 'How to use Folio, a collaborative Markdown docs and knowledge base app, and how to extend it with its API, MCP server and browser plugins.'
export const HELP_IMAGE_PATTERN = /\.(?:png|jpe?g|webp|gif|svg)$/i

const SLUG_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A page's app URL, with an optional heading. */
export function helpPath(slug: string, hash?: string): string {
  const path = slug ? `${HELP_PATH}/${slug}` : HELP_PATH
  return hash ? `${path}#${hash}` : path
}

export const helpMarkdownPath = (slug: string) => `${HELP_PATH}/${slug || 'index'}.md`

/** The slug in a /help URL path: '' for /help, null for anything that isn't a page address. */
export function helpSlugOf(pathname: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (path === HELP_PATH) return ''
  if (!path.startsWith(`${HELP_PATH}/`)) return null
  const rest = path.slice(HELP_PATH.length + 1)
  return rest.split('/').every(segment => SLUG_SEGMENT.test(segment)) ? rest : null
}

export interface HelpHeading {
  level: 2 | 3 | 4
  text: string
  id: string
}

export interface HelpPage {
  /** '' for the first page, else e.g. `plugins/hooks`. */
  slug: string
  title: string
  navTitle: string
  section: string
  order: number
  summary: string
  /** The Markdown after the front matter, without its leading `# Title`. */
  body: string
  headings: HelpHeading[]
  /** The file's path under docs/help/, such as `plugins/hooks.md`. */
  sourcePath: string
}

interface HelpSection {
  title: string
  pages: HelpPage[]
}

interface HelpSearchItem {
  id: string
  kind: 'page' | 'heading'
  slug: string
  hash?: string
  title: string
  /** `Section / Page`, shown under a result. */
  crumbs: string
  /** What a result shows when the query isn't in its text. */
  description: string
  text: string
}

export interface HelpCatalog {
  pages: HelpPage[]
  sections: HelpSection[]
  bySlug: ReadonlyMap<string, HelpPage>
  searchItems: HelpSearchItem[]
}

export const lexHelp = (markdown: string): Token[] => Lexer.lex(markdown, { gfm: true })

/** A heading's anchor as GitHub makes it, except that `&` reads as `and`. */
export function slugifyHeading(text: string): string {
  return text.toLowerCase().trim()
    .replace(/&/g, ' and ')
    .replace(/[^\p{Letter}\p{Number}\s_-]/gu, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'section'
}

/** Unique anchors for a page's headings in order: the same heading twice gets `-2`, `-3`. */
export function headingSlugger(): (text: string) => string {
  const seen = new Map<string, number>()
  return text => {
    const base = slugifyHeading(text)
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count + 1}`
  }
}

/** The words of inline tokens: text and code as they read, links by their text, images by their alt. */
export function inlineText(tokens: readonly Token[] | undefined): string {
  return (tokens ?? []).map(token => {
    switch (token.type) {
      case 'text': return 'tokens' in token && token.tokens ? inlineText(token.tokens) : (token as Tokens.Text).text
      case 'codespan': return (token as Tokens.Codespan).text
      case 'escape': return (token as Tokens.Escape).text
      case 'br': return ' '
      case 'image': return (token as Tokens.Image).text
      case 'link': case 'strong': case 'em': case 'del': return inlineText((token as Tokens.Link).tokens)
      default: return ''
    }
  }).join('')
}

/** Words of block tokens, for search: paragraphs, list items, table cells and code. */
function blockText(tokens: readonly Token[]): string {
  const parts: string[] = []
  const walk = (list: readonly Token[]) => {
    for (const token of list) {
      if (token.type === 'paragraph' || token.type === 'heading') parts.push(inlineText((token as Tokens.Paragraph).tokens))
      else if (token.type === 'code') parts.push((token as Tokens.Code).text)
      else if (token.type === 'list') for (const item of (token as Tokens.List).items) walk(item.tokens)
      else if (token.type === 'blockquote') walk((token as Tokens.Blockquote).tokens)
      else if (token.type === 'table') {
        const table = token as Tokens.Table
        for (const cell of [...table.header, ...table.rows.flat()]) parts.push(inlineText(cell.tokens))
      } else if (token.type === 'text') parts.push(inlineText((token as Tokens.Text).tokens) || (token as Tokens.Text).text)
    }
  }
  walk(tokens)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/** The page's H2–H4 headings with their anchors, and where each starts in the top-level tokens. */
function headingsIn(tokens: readonly Token[]): Array<{ index: number; heading: HelpHeading }> {
  const slug = headingSlugger()
  const found: Array<{ index: number; heading: HelpHeading }> = []
  tokens.forEach((token, index) => {
    if (token.type !== 'heading') return
    const { depth, tokens: inline } = token as Tokens.Heading
    if (depth < 2 || depth > 4) return
    const text = inlineText(inline).trim()
    found.push({ index, heading: { level: depth as 2 | 3 | 4, text, id: slug(text) } })
  })
  return found
}

/** Headings of a body, as the renderer anchors them. */
const helpHeadings = (body: string): HelpHeading[] => headingsIn(lexHelp(body)).map(({ heading }) => heading)

function frontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const text = raw.replace(/\r\n?/g, '\n')
  if (!text.startsWith('---\n')) return { meta: {}, body: text }
  const end = text.indexOf('\n---', 4)
  if (end === -1) return { meta: {}, body: text }
  const meta: Record<string, string> = {}
  for (const line of text.slice(4, end).split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0 || line.trim().startsWith('#')) continue
    let value = line.slice(colon + 1).trim()
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1)
    meta[line.slice(0, colon).trim().toLowerCase()] = value
  }
  return { meta, body: text.slice(end + 4).replace(/^\n+/, '') }
}

/** `index.md` → '', `plugins/index.md` → `plugins`, `plugins/hooks.md` → `plugins/hooks`. */
function slugOfSource(sourcePath: string): string {
  const parts = sourcePath.replace(/\.md$/i, '').split('/').filter(Boolean)
  if (parts.at(-1) === 'index') parts.pop()
  return parts.join('/')
}

function parsePage(sourcePath: string, raw: string): HelpPage | null {
  const { meta, body: withTitle } = frontMatter(raw)
  if (meta.draft === 'true') return null
  const h1 = /^#\s+(.+?)\s*#*\s*$/m.exec(withTitle)
  const body = withTitle.replace(/^#\s+.*(?:\n+|$)/, '').trimEnd() + '\n'
  const title = meta.title || h1?.[1] || slugOfSource(sourcePath) || HELP_TITLE
  const order = Number(meta.order)
  return {
    slug: slugOfSource(sourcePath),
    title,
    navTitle: meta.navtitle || title,
    section: meta.section || 'Help',
    order: Number.isFinite(order) ? order : 999,
    summary: meta.summary ?? '',
    body,
    headings: helpHeadings(body),
    sourcePath,
  }
}

/** The catalog from `{ path under docs/help/: file contents }`. */
export function buildHelpCatalog(files: Readonly<Record<string, string>>): HelpCatalog {
  const pages = Object.entries(files)
    .map(([path, raw]) => parsePage(path, raw))
    .filter((page): page is HelpPage => page !== null)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  const sections = new Map<string, HelpPage[]>()
  for (const page of pages) sections.set(page.section, [...(sections.get(page.section) ?? []), page])
  return {
    pages,
    sections: [...sections].map(([title, list]) => ({ title, pages: list })),
    bySlug: new Map(pages.map(page => [page.slug, page])),
    searchItems: searchItems(pages),
  }
}

function searchItems(pages: readonly HelpPage[]): HelpSearchItem[] {
  return pages.flatMap(page => {
    const tokens = lexHelp(page.body)
    const crumbs = `${page.section} / ${page.title}`
    const starts = headingsIn(tokens)
    return [
      { id: `page:${page.slug}`, kind: 'page' as const, slug: page.slug, title: page.title, crumbs, description: page.summary, text: blockText(tokens) },
      // A heading's own text runs to the next heading at its level or above.
      ...starts.map((start, n) => {
        const end = starts.slice(n + 1).find(next => next.heading.level <= start.heading.level)?.index ?? tokens.length
        const text = blockText(tokens.slice(start.index + 1, end)).slice(0, 2000)
        return {
          id: `heading:${page.slug}#${start.heading.id}`, kind: 'heading' as const, slug: page.slug, hash: start.heading.id,
          title: start.heading.text, crumbs, description: text.slice(0, 180), text,
        }
      }),
    ]
  })
}

export interface HelpSearchHit {
  item: HelpSearchItem
  score: number
  snippet: string
  /** The longest query word, to highlight on the page a result opens. */
  term: string | null
}

function snippetOf(text: string, needle: string, terms: readonly string[], fallback: string): string {
  const lower = text.toLowerCase()
  let at = lower.indexOf(needle)
  for (const term of terms) if (at === -1) at = lower.indexOf(term)
  if (at === -1) return fallback || text.slice(0, 140)
  const start = Math.max(0, at - 48)
  const end = Math.min(text.length, at + 120)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`
}

/** Pages and headings containing every word of the query, best first: title matches before body ones. */
export function searchHelp(items: readonly HelpSearchItem[], query: string): HelpSearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const terms = needle.split(/\s+/)
  const term = terms.filter(word => word.length >= 2).sort((a, b) => b.length - a.length)[0] ?? null
  const hits: HelpSearchHit[] = []
  for (const item of items) {
    const title = item.title.toLowerCase()
    const text = item.text.toLowerCase()
    const haystack = `${title}\n${item.description.toLowerCase()}\n${item.crumbs.toLowerCase()}\n${text}`
    if (!terms.every(word => haystack.includes(word))) continue
    let score = item.kind === 'page' ? 12 : 8
    if (title === needle) score += 140
    else if (title.includes(needle)) score += 100
    else if (terms.every(word => title.includes(word))) score += 72
    if (item.description.toLowerCase().includes(needle)) score += 36
    let count = 0
    for (let at = text.indexOf(needle); at !== -1 && count < 8; at = text.indexOf(needle, at + needle.length)) count++
    hits.push({ item, score: score + count * 4, snippet: snippetOf(item.text, needle, terms, item.description), term })
  }
  return hits.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
}

type HelpLink =
  | { kind: 'page'; slug: string; hash?: string }
  | { kind: 'anchor'; hash: string }
  | { kind: 'app'; href: string }
  /** Something the server answers rather than a page of the app: `/llms.txt`, a `.md` page, a download. */
  | { kind: 'file'; href: string }
  | { kind: 'external'; href: string }
  /** The desktop app's Connect page, for this server. */
  | { kind: 'connect' }
  | null

/**
 * Where a link on a page goes: another page (`hooks.md#order`, `../api/index.md`, `/help/plugins`), a
 * heading on this page (`#order`), a page of the app (`/plugins`), a file, another site, or the desktop app. Anything else,
 * such as a page that doesn't exist, is null and shows as plain text.
 */
export function resolveHelpLink(rawHref: string, fromSource: string, known: ReadonlySet<string>): HelpLink {
  const href = rawHref.trim()
  if (!href) return null
  if (href === DESKTOP_CONNECT_LINK) return { kind: 'connect' }
  if (href.startsWith('#')) return href.length > 1 ? { kind: 'anchor', hash: href.slice(1) } : null
  const [path = '', hash] = href.split('#', 2) as [string, string | undefined]
  const withHash = <T extends object>(link: T) => (hash ? { ...link, hash } : link)
  if (path.startsWith('/') && !path.startsWith('//')) {
    if (/\.(?:md|txt|json|mjs|zip)$/i.test(path) || path.startsWith(HELP_FILES_PATH)) return { kind: 'file', href }
    const slug = helpSlugOf(path)
    if (slug !== null) return known.has(slug) ? withHash({ kind: 'page' as const, slug }) : null
    return { kind: 'app', href }
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//')) {
    if (!/\.md$/i.test(path)) return null
    const target = resolveRelativePath(fromSource, path)
    const slug = target === null ? null : slugOfSource(target)
    return slug !== null && known.has(slug) ? withHash({ kind: 'page' as const, slug }) : null
  }
  try {
    const url = new URL(href)
    if (['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password) return { kind: 'external', href: url.href }
  } catch { /* not a URL */ }
  return null
}

/** An image's path under docs/help/ (`images/plugins.webp`), or null when it isn't one of Help's own. */
export function resolveHelpImage(rawSrc: string, fromSource: string): string | null {
  const src = rawSrc.trim()
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('/') || !HELP_IMAGE_PATTERN.test(src)) return null
  return resolveRelativePath(fromSource, src)
}

/** Rewrites link and image targets in Markdown, leaving fenced code and code spans alone. */
function rewriteTargets(markdown: string, rewrite: (target: string, image: boolean) => string): string {
  let fence: string | null = null
  return markdown.split('\n').map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
      return line
    }
    if (fence) return line
    // Code spans step aside while links are rewritten, so a link whose text is code still counts.
    const spans: string[] = []
    const masked = line.replace(/(`+)[^`]*?\1/g, span => `${SPAN_MARK}${spans.push(span) - 1}${SPAN_MARK}`)
    return masked
      .replace(/(!?)\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (_whole, bang: string, text: string, target: string, title: string) =>
        `${bang}[${text}](${rewrite(target, bang === '!')}${title})`)
      .replace(SPAN_PLACEHOLDER, (_whole, n: string) => spans[Number(n)]!)
  }).join('\n')
}

/** Stands in for a code span while links are rewritten: a private-use character, never in Help's text. */
const SPAN_MARK = '\uE000'
const SPAN_PLACEHOLDER = new RegExp(`${SPAN_MARK}(\\d+)${SPAN_MARK}`, 'g')

/** A page as Markdown for LLMs and scripts: its title and summary, then the body with every link absolute. */
export function helpPageMarkdown(page: HelpPage, catalog: HelpCatalog, site: string): string {
  const known = new Set(catalog.bySlug.keys())
  const body = rewriteTargets(page.body, (target, image) => {
    if (image) {
      const path = resolveHelpImage(target, page.sourcePath)
      return path ? `${site}${HELP_PATH}/${path}` : target
    }
    const link = resolveHelpLink(target, page.sourcePath, known)
    if (!link) return target
    if (link.kind === 'page') return `${site}${helpMarkdownPath(link.slug)}${link.hash ? `#${link.hash}` : ''}`
    if (link.kind === 'anchor') return `${site}${helpMarkdownPath(page.slug)}#${link.hash}`
    if (link.kind === 'app' || link.kind === 'file') return `${site}${link.href}`
    if (link.kind === 'connect') return desktopConnectUrl(site)
    return link.href
  })
  return [`# ${page.title}`, '', ...(page.summary ? [`> ${page.summary}`, ''] : []), body.trimEnd(), ''].join('\n')
}

export function llmsTxt(catalog: HelpCatalog, site: string): string {
  return [
    `# ${HELP_TITLE}`,
    '',
    `> ${HELP_DESCRIPTION}`,
    '',
    'Every page below is plain Markdown. For the API and MCP server, start with the API section. To build a plugin, read the plugin pages; coding agents should also read Developing plugins with AI agents.',
    '',
    `- All pages in one file: ${site}${LLMS_FULL_PATH}`,
    `- MCP server (Streamable HTTP, Bearer token): ${site}${MCP_PATH}`,
    `- Plugin test script: ${site}${PLUGIN_HARNESS_PATH}`,
    ...catalog.sections.flatMap(section => [
      '',
      `## ${section.title}`,
      '',
      ...section.pages.map(page => `- [${page.title}](${site}${helpMarkdownPath(page.slug)})${page.summary ? `: ${page.summary}` : ''}`),
    ]),
    '',
  ].join('\n')
}

export function llmsFullTxt(catalog: HelpCatalog, site: string): string {
  return [
    `# ${HELP_TITLE}`,
    '',
    `> ${HELP_DESCRIPTION}`,
    '',
    `Index: ${site}${LLMS_PATH}. ${catalog.pages.length} pages follow, each starting with its own level-one heading.`,
    '',
    ...catalog.pages.map(page => helpPageMarkdown(page, catalog, site)),
  ].join('\n')
}
