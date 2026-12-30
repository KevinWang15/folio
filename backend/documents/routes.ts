import { DRIVE_OWNERS, DRIVE_SORTS, type DriveQuery, type DriveView } from '#shared/drive.ts'
import type { FastifyInstance } from 'fastify'
import {
  DOCS_PATH,
  DOCUMENT_MAX_BYTES,
  FAVORITES_PATH,
  SIDEBAR_PINS_PATH,
  TEMPLATES_PATH,
  type CreateDocumentRequest,
  type MoveDocumentRequest,
  type SaveDocumentContentRequest,
  type UpdateDocumentMetaRequest,
} from '#shared/documents.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { marked } from 'marked'
import { auditActor } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { escapeHtml, sanitizeExportHtml } from '../lib/sanitizeHtml.ts'
import { filled, flagQuery, idParams, limitQuery, nullableText, nullableUuid, optionalText, parseLimit, shareQuery, uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import type { DocumentRepository } from './repository.ts'

export function documentRoutes(
  app: FastifyInstance,
  { docs, shares, authn }: { docs: DocumentRepository; shares: ShareRepository; authn: Authentication },
) {
  // Space document hierarchy tree
  app.get<{ Params: { id: string } }>(
    `${SPACES_PATH}/:id/tree`,
    { config: routeAccess.reader(), schema: { params: idParams } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return { tree: await docs.getTree(user?.id ?? null, request.params.id) }
    },
  )

  // Home views: recent, favorites, shared, trash, all
  app.get<{ Querystring: Omit<DriveQuery, 'offset' | 'limit'> & { view?: DriveView | 'all'; limit?: string; offset?: string } }>(DOCS_PATH, {
    config: routeAccess.authenticated(),
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      view: { type: 'string', enum: ['recent', 'favorites', 'shared', 'trash', 'all'] },
      q: { type: 'string', maxLength: 200 },
      counts: { type: 'string', enum: ['home'] },
      owner: { type: 'string', enum: DRIVE_OWNERS },
      sort: { type: 'string', enum: DRIVE_SORTS },
      limit: limitQuery,
      offset: { type: 'string', pattern: '^[0-9]{1,9}$' },
    } } },
  }, async request => {
    const { view = 'recent', limit: rawLimit, offset = '0', ...filters } = request.query
    const limit = parseLimit(rawLimit, 80, 80)
    const user = await authn.require(request, 'docs:read')
    if (filters.counts && (view === 'trash' || view === 'all')) {
      throw new ApiProblem('invalidInput', { detail: 'counts=home works only with the recent, favorites and shared views.' })
    }
    if (view === 'favorites' || filters.counts === 'home') await authn.require(request, 'favorites:read')
    return docs.listHome(user.id, view, { ...filters, limit, offset: Number(offset) })
  })

  // Create document
  app.post<{ Body: CreateDocumentRequest }>(
    DOCS_PATH,
    {
      config: routeAccess.authenticated(),
      bodyLimit: DOCUMENT_MAX_BYTES,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['spaceId'],
          properties: {
            spaceId: uuid,
            parentId: nullableUuid(),
            title: optionalText(240),
            icon: nullableText(60),
            docType: { type: 'string', enum: ['doc', 'folder'] },
            markdown: { type: 'string', maxLength: 2_000_000 },
            templateId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      return reply.status(201).send(await docs.create(user.id, request.body, await auditActor(authn, request)))
    },
  )

  // Read a document using the request principal and any link session.
  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id`,
    { config: routeAccess.reader(), schema: { params: idParams, querystring: shareQuery } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      const share = await shares.forRequest(request, user !== null)
      const doc = await docs.get(user?.id ?? null, request.params.id, share)
      if (user) void docs.recordView(user.id, doc.id).catch(() => undefined)
      return doc
    },
  )

  // Update metadata (supports anonymous editor share links for title editing)
  app.patch<{ Params: { id: string }; Body: UpdateDocumentMetaRequest; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id`,
    {
      config: routeAccess.reader(),
      schema: {
        params: idParams,
        querystring: shareQuery,
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            title: optionalText(240),
            icon: nullableText(60),
            coverUrl: nullableText(2048),
          },
        },
      },
    },
    async request => {
      const user = await authn.reader(request, 'docs:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      return docs.updateMeta(user?.id ?? null, request.params.id, request.body, share, await auditActor(authn, request))
    },
  )

  // Save canonical Markdown content (also creates auto-snapshots & triggers search indexing)
  app.put<{ Params: { id: string }; Body: SaveDocumentContentRequest; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/content`,
    {
      config: routeAccess.reader(),
      bodyLimit: DOCUMENT_MAX_BYTES,
      schema: {
        params: idParams,
        querystring: shareQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['markdown'],
          properties: {
            markdown: { type: 'string', maxLength: 2_000_000 },
            title: optionalText(240),
            changeSummary: optionalText(240),
            createSnapshot: { type: 'boolean' },
            yjsEpoch: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async request => {
      const user = await authn.reader(request, 'docs:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      return docs.saveContent(user?.id ?? null, request.params.id, request.body, share)
    },
  )

  // Move / reparent document
  app.post<{ Params: { id: string }; Body: MoveDocumentRequest }>(
    `${DOCS_PATH}/:id/move`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['targetParentId'],
          properties: {
            targetSpaceId: uuid,
            confirmAccessChange: { type: 'boolean' },
            targetParentId: nullableUuid(),
            sortOrder: { type: 'number' },
          },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'docs:write')
      return docs.move(user.id, request.params.id, request.body, await auditActor(authn, request))
    },
  )

  // Duplicate
  app.post<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/duplicate`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      return reply.status(201).send(await docs.duplicate(user.id, request.params.id, await auditActor(authn, request)))
    },
  )

  // Trash / Restore / Purge
  app.delete<{ Params: { id: string }; Querystring: { purge?: '1' } }>(
    `${DOCS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: {
      params: idParams,
      querystring: { type: 'object', additionalProperties: false, properties: { purge: flagQuery } },
    } },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      const actor = await auditActor(authn, request)
      if (request.query.purge) {
        await docs.purge(user.id, request.params.id, actor)
      } else {
        await docs.trash(user.id, request.params.id, actor)
      }
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/restore`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async request => {
      const user = await authn.require(request, 'docs:write')
      return docs.restoreFromTrash(user.id, request.params.id, await auditActor(authn, request))
    },
  )

  // Export Markdown or sanitized HTML
  app.get<{ Params: { id: string }; Querystring: { format?: 'md' | 'html'; shareRef?: string } }>(
    `${DOCS_PATH}/:id/export`,
    { config: routeAccess.reader(), schema: {
      params: idParams,
      querystring: { type: 'object', additionalProperties: false, properties: {
        format: { type: 'string', enum: ['md', 'html'] }, shareRef: uuid,
      } },
    } },
    async (request, reply) => {
      const user = await authn.reader(request, 'docs:read')
      const share = await shares.forRequest(request, user !== null)
      if (share && !share.allowExport) throw new ApiProblem('forbidden', { detail: 'Export is disabled for this share link.' })
      const doc = await docs.get(user?.id ?? null, request.params.id, share)
      const safeName = doc.title.replace(/[/\\?%*:|"<>]/g, '_').slice(0, 120) || 'document'
      reply.header('Cache-Control', 'no-store')
      if (request.query.format === 'html') {
        const rendered = sanitizeExportHtml(await marked.parse(doc.markdown, { gfm: true }))
        const safeTitle = escapeHtml(doc.title)
        const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;"><title>${safeTitle}</title>
<style>body{max-width:780px;margin:40px auto;padding:0 24px;font-family:system-ui,-apple-system,sans-serif;line-height:1.7;color:#18181b}pre{background:#f4f4f5;padding:14px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,monospace}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d4d4d8;padding:8px 12px;text-align:left}blockquote{border-left:3px solid #6366f1;margin:16px 0;padding:4px 16px;color:#52525b}</style>
</head>
<body><h1>${safeTitle}</h1>${rendered}</body>
</html>`
        reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; sandbox")
        reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}.html`)}`)
        return reply.type('text/html; charset=utf-8').send(html)
      }
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}.md`)}`)
      const startsWithTitle = doc.markdown.trimStart().toLowerCase().startsWith(`# ${doc.title.trim().toLowerCase()}`)
      const mdOutput = startsWithTitle ? doc.markdown : `# ${doc.title}\n\n${doc.markdown}`
      return reply.type('text/markdown; charset=utf-8').send(mdOutput)
    },
  )

  // Personal lists require an account even when a page allows anonymous reading.
  app.get(SIDEBAR_PINS_PATH, { config: routeAccess.authenticated() }, async request => {
    const user = await authn.require(request, 'favorites:read')
    await authn.require(request, 'docs:read')
    return { pins: await docs.listSidebarPins(user.id) }
  })

  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<{ Params: { id: string } }>({
      method, url: `${SIDEBAR_PINS_PATH}/:id`, config: routeAccess.authenticated(),
      schema: { params: idParams },
      async handler(request, reply) {
        const user = await authn.require(request, 'favorites:write')
        await docs.setSidebarPin(user.id, request.params.id, method === 'PUT')
        return reply.status(204).send()
      },
    })
    app.route<{ Params: { kind: 'doc' | 'space'; id: string } }>({
      method, url: `${FAVORITES_PATH}/:kind/:id`, config: routeAccess.authenticated(),
      schema: { params: { type: 'object', required: ['kind', 'id'], properties: { kind: { type: 'string', enum: ['doc', 'space'] }, id: uuid } } },
      async handler(request, reply) {
        const user = await authn.require(request, 'favorites:write')
        await docs.toggleFavorite(user.id, request.params.kind, request.params.id, method === 'PUT')
        return reply.status(204).send()
      },
    })
  }

  // Templates
  app.get(TEMPLATES_PATH, { config: routeAccess.reader() }, async request => {
    const user = await authn.reader(request, 'docs:read')
    return { templates: await docs.listTemplates(user?.id ?? null) }
  })

  app.post<{ Body: { title: string; description?: string; category?: string; icon?: string; markdown: string; spaceId?: string | null } }>(
    TEMPLATES_PATH,
    {
      config: routeAccess.authenticated(),
      bodyLimit: 1024 * 1024,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'markdown'],
          properties: {
            title: filled(160),
            description: optionalText(400),
            category: optionalText(80),
            icon: optionalText(60),
            markdown: { type: 'string', maxLength: 500_000 },
            spaceId: nullableUuid(),
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      return reply.status(201).send(await docs.createTemplate(user.id, request.body))
    },
  )
}
