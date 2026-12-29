/**
 * Folio's public docs: the pages in docs/ that start with front matter. The server serves each page as
 * Markdown at /help/<slug>.md with absolute links, an index at /llms.txt and every page at /llms-full.txt;
 * the app shows them at /help/<slug>. Pages without front matter are for people working on Folio itself.
 */

export const DOCS_TITLE = 'Folio'
export const DOCS_DESCRIPTION = 'Folio is a collaborative Markdown docs and knowledge base app with access control, live editing, version history, search, an MCP server, a REST API and browser plugins.'
export const LLMS_PATH = '/llms.txt'
export const LLMS_FULL_PATH = '/llms-full.txt'
/** Docs pages live under /help: /docs/<id> is where Folio opens a document. */
export const DOCS_ROUTE = '/help'
export const PLUGIN_HARNESS_PATH = '/help/files/folio-plugin.mjs'

export const docMarkdownPath = (slug: string) => `${DOCS_ROUTE}/${slug}.md`
export const docPagePath = (slug: string) => `${DOCS_ROUTE}/${slug}`

export interface DocPage {
  slug: string
  title: string
  summary: string
  section: string
  order: number
  /** The Markdown after the front matter, starting with the page's level-one heading. */
  body: string
}

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n+/
const SLUG = /^[a-z0-9][a-z0-9-]*$/

/** Parses a docs file. Returns null for a file without front matter, which is not a public page. */
export function parseDocPage(slug: string, source: string): DocPage | null {
  const match = FRONT_MATTER.exec(source.replace(/\r\n/g, '\n'))
  if (!match || !SLUG.test(slug)) return null
  const fields = Object.fromEntries(match[1].split('\n').map(line => {
    const colon = line.indexOf(':')
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()]
  }))
  if (!fields.title || !fields.summary || !fields.section) {
    throw new Error(`docs/${slug}.md: front matter needs title, summary and section`)
  }
  return {
    slug,
    title: fields.title,
    summary: fields.summary,
    section: fields.section,
    order: Number(fields.order ?? 100),
    body: source.replace(/\r\n/g, '\n').slice(match[0].length).trimEnd() + '\n',
  }
}

/** The public pages among `files` (file name without `.md` → contents), in reading order. */
export function docsCatalog(files: Readonly<Record<string, string>>): DocPage[] {
  return Object.entries(files)
    .map(([slug, source]) => parseDocPage(slug, source))
    .filter((page): page is DocPage => page !== null)
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug))
}

/**
 * Rewrites links in a page: `other.md` (with an optional #fragment) becomes `toPage(slug)`, and site paths
 * such as `/plugins` become absolute when `site` is given. Links inside code are left alone.
 */
export function rewriteDocLinks(markdown: string, toPage: (slug: string, hash: string) => string, site = ''): string {
  return markdown.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part, i) => i % 2 ? part : part.replace(
    /\]\(([^)\s]+)\)/g,
    (whole, href: string) => {
      const page = /^([a-z0-9][a-z0-9-]*)\.md(#[^)]*)?$/.exec(href)
      if (page) return `](${toPage(page[1], page[2] ?? '')})`
      if (site && href.startsWith('/') && !href.startsWith('//')) return `](${site}${href})`
      return whole
    },
  )).join('')
}

/** A page as served to scripts and LLMs: absolute links to other pages' Markdown and to the site. */
export function docMarkdown(page: DocPage, site: string): string {
  return rewriteDocLinks(page.body, (slug, hash) => `${site}${docMarkdownPath(slug)}${hash}`, site)
}

/** /llms.txt: an index of the docs in the llmstxt.org format. */
export function llmsTxt(pages: readonly DocPage[], site: string): string {
  const sections = [...new Set(pages.map(page => page.section))]
  return [
    `# ${DOCS_TITLE}`,
    '',
    `> ${DOCS_DESCRIPTION}`,
    '',
    'Every page below is plain Markdown. To use the API or MCP server, start with the API page. To build a plugin, read the plugin pages; coding agents should also read the page on developing with AI agents.',
    '',
    `- All pages in one file: ${site}${LLMS_FULL_PATH}`,
    `- MCP server (Streamable HTTP, Bearer token): ${site}/mcp`,
    `- Plugin test script: ${site}${PLUGIN_HARNESS_PATH}`,
    ...sections.flatMap(section => [
      '',
      `## ${section}`,
      '',
      ...pages.filter(page => page.section === section).map(page => `- [${page.title}](${site}${docMarkdownPath(page.slug)}): ${page.summary}`),
    ]),
    '',
  ].join('\n')
}

/** /llms-full.txt: every page, in reading order. */
export function llmsFullTxt(pages: readonly DocPage[], site: string): string {
  return [
    `# ${DOCS_TITLE}`,
    '',
    `> ${DOCS_DESCRIPTION}`,
    '',
    `Index: ${site}${LLMS_PATH}. ${pages.length} pages follow, each starting with its own level-one heading.`,
    '',
    ...pages.map(page => `${docMarkdown(page, site)}\n`),
  ].join('\n')
}
