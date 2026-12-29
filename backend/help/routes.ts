import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance, FastifyReply } from 'fastify'
import {
  buildHelpCatalog,
  HELP_IMAGE_PATTERN,
  HELP_IMAGES_PATH,
  HELP_PATH,
  helpPageMarkdown,
  helpSlugOf,
  llmsFullTxt,
  llmsTxt,
  LLMS_FULL_PATH,
  LLMS_PATH,
  type HelpCatalog,
} from '#shared/help.ts'
import { routeAccess } from '../auth/routeAuthz.ts'

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
}

/** docs/help/ beside the bundled server in production (scripts/build-server.mjs copies it), or the repository's. */
export function defaultHelpDir(): string {
  for (const candidate of ['./help/', '../../docs/help/']) {
    const path = fileURLToPath(new URL(candidate, import.meta.url))
    if (existsSync(path)) return path
  }
  throw new Error('Folio Help pages (docs/help/) not found')
}

function readPages(root: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.md')) files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return files
}

/**
 * Help as text for LLMs and scripts (shared/help.ts): /llms.txt, /llms-full.txt, each page at
 * /help/<slug>.md (and at /help/<slug> for a client that doesn't ask for HTML), and the pages' images.
 * A browser opening /help/<slug> gets the app. With `live` (development) the pages are re-read on every
 * request, so edits show at once.
 */
export function helpRoutes(app: FastifyInstance, { dir, site, live }: { dir: string; site: string; live: boolean }) {
  let catalog: HelpCatalog = buildHelpCatalog(readPages(dir))
  const current = () => (live ? (catalog = buildHelpCatalog(readPages(dir))) : catalog)
  const cache = live ? 'no-cache' : 'public, max-age=300'
  const text = (reply: FastifyReply, type: string, body: string) =>
    reply.header('Cache-Control', cache).header('Vary', 'Accept').type(type).send(body)
  const notFound = (reply: FastifyReply, what: string) =>
    reply.code(404).type('text/plain; charset=utf-8').send(`${what} is not a Help page. The index is at ${site}${LLMS_PATH}\n`)

  app.get(LLMS_PATH, { config: routeAccess.public() }, async (_request, reply) => text(reply, 'text/plain; charset=utf-8', llmsTxt(current(), site)))
  app.get(LLMS_FULL_PATH, { config: routeAccess.public() }, async (_request, reply) => text(reply, 'text/plain; charset=utf-8', llmsFullTxt(current(), site)))

  const answer = async (path: string, accept: string | undefined, reply: FastifyReply) => {
    if (path.startsWith(HELP_IMAGES_PATH)) {
      const name = path.slice(HELP_IMAGES_PATH.length)
      const file = join(dir, 'images', name)
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || !HELP_IMAGE_PATTERN.test(name) || !existsSync(file)) return notFound(reply, path)
      return reply.header('Cache-Control', cache).type(IMAGE_TYPES[name.split('.').pop()!.toLowerCase()]!).send(readFileSync(file))
    }
    const markdown = path.endsWith('.md')
    // A browser asking for a page gets the app, which shows it; scripts get the Markdown.
    if (!markdown && accept?.includes('text/html')) return reply.callNotFound()
    const slug = markdown ? helpSlugOf(path.slice(0, -3).replace(/\/index$/, '') || HELP_PATH) : helpSlugOf(path)
    const page = slug === null ? undefined : current().bySlug.get(slug)
    if (!page) return notFound(reply, path)
    return text(reply, 'text/markdown; charset=utf-8', helpPageMarkdown(page, current(), site))
  }

  app.get(HELP_PATH, { config: routeAccess.public() }, async (request, reply) => answer(HELP_PATH, request.headers.accept, reply))
  app.get(`${HELP_PATH}/*`, { config: routeAccess.public() }, async (request, reply) =>
    answer(decodeURIComponent((request.url.split('?')[0] ?? '').slice(request.url.indexOf(HELP_PATH))), request.headers.accept, reply))
}
