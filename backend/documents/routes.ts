import { DRIVE_OWNERS, DRIVE_SORTS, type DriveQuery, type DriveView } from '#shared/drive.ts'
import type { FastifyInstance } from 'fastify'
import {
  DOCS_PATH,
  FAVORITES_PATH,
  SIDEBAR_PINS_PATH,
  SHARES_RESOLVE_PATH,
  SHARING_ROLES,
  TEMPLATES_PATH,
  type CreateDocumentRequest,
  type CreateShareLinkRequest,
  type MoveDocumentRequest,
  type SaveDocumentContentRequest,
  type UpdateDocumentMetaRequest,
} from '#shared/documents.ts'
import { SPACES_PATH } from '#shared/spaces.ts'
import { marked } from 'marked'
import { actorFromRequest } from '../audit.ts'
import { cookieOptions, type Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { escapeHtml, sanitizeExportHtml } from '../lib/sanitizeHtml.ts'
import { filled, nullableText, nullableUuid, optionalText, sharingFields, uuid } from '../schemas.ts'
import type { Database } from '../db.ts'
import { readablePage, scopedPages } from '../access/documentScope.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import type { ShareRepository } from '../shares/repository.ts'
import type { DocumentRepository } from './repository.ts'

export function documentRoutes(
  app: FastifyInstance,
  {
    db,
    docs,
    shares,
    authn,
    site,
    secure,
  }: {
    db: Database
    docs: DocumentRepository
    shares: ShareRepository
    authn: Authentication
    site: string
    secure: boolean
  },
) {
  const shareCookieOpts = cookieOptions(secure)

  async function auditActor(request: Parameters<Authentication['caller']>[0], userId: string | null) {
    const caller = await authn.caller(request)
    const impId = caller?.via === 'session' ? caller.impersonator?.id : undefined
    return actorFromRequest(request, userId, impId)
  }

  // Space document hierarchy tree
  app.get<{ Params: { id: string } }>(
    `${SPACES_PATH}/:id/tree`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return { tree: await docs.getTree(user?.id ?? null, request.params.id) }
    },
  )

  // Home views: recent, favorites, shared, trash, all
  app.get<{ Querystring: Omit<DriveQuery, 'offset' | 'limit'> & { view?: DriveView | 'all'; limit?: string; offset?: string } }>(DOCS_PATH, {
    config: routeAccess.authenticated(),
    schema: { querystring: { type: 'object', properties: {
      view: { type: 'string', enum: ['recent', 'favorites', 'shared', 'trash', 'all'] },
      q: { type: 'string', maxLength: 200 },
      counts: { type: 'string', enum: ['home'] },
      owner: { type: 'string', enum: DRIVE_OWNERS },
      sort: { type: 'string', enum: DRIVE_SORTS },
      limit: { type: 'string', pattern: '^[1-9][0-9]?$' },
      offset: { type: 'string', pattern: '^[0-9]{1,9}$' },
    } } },
  }, async request => {
    const { view = 'recent', limit = '80', offset = '0', ...filters } = request.query
    if (Number(limit) > 80) throw new ApiProblem('invalidInput')
    const user = await authn.require(request, 'docs:read')
    if (filters.counts && (view === 'trash' || view === 'all')) throw new ApiProblem('invalidInput')
    if (view === 'favorites' || filters.counts === 'home') await authn.require(request, 'favorites:read')
    return docs.listHome(user.id, view, { ...filters, limit: Number(limit), offset: Number(offset) })
  })

  // Create document
  app.post<{ Body: CreateDocumentRequest }>(
    DOCS_PATH,
    {
      config: routeAccess.authenticated(),
      bodyLimit: 4 * 1024 * 1024,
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
      return reply.status(201).send(await docs.create(user.id, request.body, await auditActor(request, user.id)))
    },
  )

  // Read a document using the request principal and any link session.
  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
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
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            title: optionalText(240),
            icon: nullableText(60),
            coverUrl: nullableText(2048),
            isPinned: { type: 'boolean' },
          },
        },
      },
    },
    async request => {
      const user = await authn.reader(request, 'docs:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      return docs.updateMeta(user?.id ?? null, request.params.id, request.body, share, await auditActor(request, user?.id ?? null))
    },
  )

  // Save canonical Markdown content (also creates auto-snapshots & triggers search indexing)
  app.put<{ Params: { id: string }; Body: SaveDocumentContentRequest; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/content`,
    {
      config: routeAccess.reader(),
      bodyLimit: 4 * 1024 * 1024,
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['markdown'],
          properties: {
            markdown: { type: 'string', maxLength: 2_000_000 },
            title: optionalText(240),
            changeSummary: optionalText(240),
            createSnapshot: { type: 'boolean' },
            source: { type: 'string', enum: ['editor', 'api'] },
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
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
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
      return docs.move(user.id, request.params.id, request.body, await auditActor(request, user.id))
    },
  )

  // Duplicate
  app.post<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/duplicate`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      return reply.status(201).send(await docs.duplicate(user.id, request.params.id, await auditActor(request, user.id)))
    },
  )

  // Trash / Restore / Purge
  app.delete<{ Params: { id: string }; Querystring: { purge?: string } }>(
    `${DOCS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'docs:write')
      const actor = await auditActor(request, user.id)
      if (request.query.purge === '1') {
        await docs.purge(user.id, request.params.id, actor)
      } else {
        await docs.trash(user.id, request.params.id, actor)
      }
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/restore`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.require(request, 'docs:write')
      return docs.restoreFromTrash(user.id, request.params.id, await auditActor(request, user.id))
    },
  )

  // Export Markdown or sanitized HTML
  app.get<{ Params: { id: string }; Querystring: { format?: string; shareRef?: string } }>(
    `${DOCS_PATH}/:id/export`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.reader(request, 'docs:read')
      const share = await shares.forRequest(request, user !== null)
      if (share && !share.allowExport) throw new ApiProblem('forbidden', { detail: 'Export is disabled for this share link.' })
      const doc = await docs.get(user?.id ?? null, request.params.id, share)
      const safeName = doc.title.replace(/[/\\?%*:|"<>]/g, '_').slice(0, 120) || 'document'
      reply.header('Cache-Control', 'no-store')
      reply.header('X-Content-Type-Options', 'nosniff')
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
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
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

  // Share Links
  app.get<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/shares`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'shares:read')
      return { links: await shares.listForDocument(user.id, request.params.id) }
    },
  )

  app.post<{ Params: { id: string }; Body: CreateShareLinkRequest }>(
    `${DOCS_PATH}/:id/shares`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['role', 'accessScope'],
          properties: {
            ...sharingFields,
            role: { type: 'string', enum: [...SHARING_ROLES] },
            accessScope: { type: 'string', enum: ['anyone', 'signed_in'] },
            password: nullableText(128),
            allowExport: { type: 'boolean' },
            expiresInDays: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1, maximum: 365 }] },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'shares:write')
      return reply.status(201).send(
        await shares.createForDocument(user.id, request.params.id, request.body, site, await auditActor(request, user.id)),
      )
    },
  )

  app.delete<{ Params: { id: string; shareId: string } }>(
    `${DOCS_PATH}/:id/shares/:shareId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'shareId'], properties: { id: uuid, shareId: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'shares:write')
      await shares.revoke(user.id, request.params.id, request.params.shareId, await auditActor(request, user.id))
      return reply.status(204).send()
    },
  )

  // A published tree has an anonymous reader just like any other request. Bound
  // navigation to the public binding rooted here, even when the visitor is staff.
  app.get<{ Params: { id: string }; Querystring: { pageId?: string } }>(
    '/api/publications/:id',
    { config: routeAccess.reader(), schema: {
      params: { type: 'object', required: ['id'], properties: { id: uuid } },
      querystring: { type: 'object', properties: { pageId: uuid } },
    } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const reader = await loadReader(db, null)
      const root = request.params.id
      reader.principal = { ...reader.principal, bindings: reader.principal.bindings.filter(b =>
        b.via.type === 'anyone' && b.place.kind === 'document' && b.place.documentId === root,
      ) }
      if (!reader.principal.bindings.length) throw new ApiProblem('documentNotFound')
      const visible = (await scopedPages(db, root, { reach: 'subtree' })).filter(page => readablePage(reader, page))
      const id = request.query.pageId ?? root
      if (!visible.some(p => p.id === root) || !visible.some(p => p.id === id)) throw new ApiProblem('documentNotFound')
      const doc = await docs.get(null, id)
      return {
        pages: visible.map(p => ({ id: p.id, title: p.title, parentId: p.id === root ? null : p.parentId })),
        document: { id, title: doc.title, markdown: doc.markdown, coverUrl: doc.coverUrl, updatedAt: doc.updatedAt },
      }
    },
  )

  app.post<{ Body: { token: string; password?: string; pageId?: string } }>(
    SHARES_RESOLVE_PATH,
    {
      config: routeAccess.reader(),
      schema: {
        body: { type: 'object', required: ['token'], additionalProperties: false,
          properties: { token: filled(120), password: optionalText(128), pageId: uuid } },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.reader(request, 'docs:read')
      const { grant, cookie } = await shares.open(request.body.token, {
        signedIn: user !== null, password: request.body.password, cookies: request.cookies, clientIp: request.ip,
      })
      const id = request.body.pageId ?? grant.documentId
      if (!grant.coveredIds.has(id)) throw new ApiProblem('documentNotFound')
      const doc = await docs.get(user?.id ?? null, id, grant)
      const guest = await loadReader(db, null)
      const pages = grant.coveredIds.size === 1
        ? [{ id: doc.id, title: doc.title, parentId: null }]
        : (await scopedPages(db, grant.documentId, { reach: 'subtree' }))
          .filter(p => grant.coveredIds.has(p.id) && readablePage(withShareGrant(guest, grant, p), p))
          .map(p => ({ id: p.id, title: p.title, parentId: p.id === grant.documentId ? null : p.parentId }))
      if (cookie) reply.setCookie(cookie.name, cookie.value, { ...shareCookieOpts, expires: grant.expiresAt })
      return { grant: { id: grant.id, role: grant.role, allowExport: grant.allowExport }, pages, document: doc }
    },
  )
}
