import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { docMarkdown, docsCatalog, llmsFullTxt, llmsTxt, LLMS_FULL_PATH, LLMS_PATH, type DocPage } from '#shared/docs.ts'
import { routeAccess } from '../auth/routeAuthz.ts'

/** docs/ beside the bundled server in production (scripts/build-server.mjs copies it), or the repository's. */
export function defaultDocsDir(): string {
  for (const candidate of ['./docs/', '../../docs/']) {
    const path = fileURLToPath(new URL(candidate, import.meta.url))
    if (existsSync(path)) return path
  }
  throw new Error('Folio docs folder not found')
}

function readDocs(dir: string): DocPage[] {
  const files = Object.fromEntries(readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .map(name => [name.slice(0, -3), readFileSync(`${dir}/${name}`, 'utf8')]))
  return docsCatalog(files)
}

/**
 * The public docs as text for scripts and LLMs: /llms.txt, /llms-full.txt and /help/<slug>.md. In the
 * browser, /help/<slug> is the app's docs page. With `live` (development) the files are re-read on every
 * request, so edits show at once.
 */
export function docsRoutes(app: FastifyInstance, { dir, site, live }: { dir: string; site: string; live: boolean }) {
  let pages = readDocs(dir)
  const current = () => (live ? (pages = readDocs(dir)) : pages)
  const cache = live ? 'no-cache' : 'public, max-age=300'

  app.get(LLMS_PATH, { config: routeAccess.public() }, async (_request, reply) =>
    reply.header('Cache-Control', cache).type('text/plain; charset=utf-8').send(llmsTxt(current(), site)))

  app.get(LLMS_FULL_PATH, { config: routeAccess.public() }, async (_request, reply) =>
    reply.header('Cache-Control', cache).type('text/plain; charset=utf-8').send(llmsFullTxt(current(), site)))

  app.get<{ Params: { slug: string } }>('/help/:slug(^[a-z0-9][a-z0-9-]*).md', { config: routeAccess.public() }, async (request, reply) => {
    const page = current().find(candidate => candidate.slug === request.params.slug)
    if (!page) return reply.code(404).type('text/plain; charset=utf-8').send(`No page ${request.params.slug}. The index is at ${site}${LLMS_PATH}\n`)
    return reply.header('Cache-Control', cache).type('text/markdown; charset=utf-8').send(docMarkdown(page, site))
  })
}
