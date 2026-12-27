import type { FastifyInstance } from 'fastify'
import {
  DOCS_PATH,
  FAVORITES_PATH,
  SHARES_RESOLVE_PATH,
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
import { cookieNames, cookieOptions, type Authentication } from '../auth/authentication.ts'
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
  const { shareUnlock: SHARE_UNLOCK_COOKIE } = cookieNames(secure)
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
  app.get<{ Querystring: { view?: string } }>(DOCS_PATH, { config: routeAccess.authenticated() }, async request => {
    const raw = request.query.view ?? 'recent'
    const view = (raw === 'favorites' || raw === 'shared' || raw === 'trash' || raw === 'all') ? raw : 'recent'
    const user = await authn.require(request, 'docs:read')
    if (view === 'favorites') await authn.require(request, 'favorites:read')
    return { documents: await docs.listHome(user.id, view) }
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

  // Read document (supports optional share token via header or query)
  app.get<{ Params: { id: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = shareToken
        ? await shares.resolve(shareToken, {
            signedIn: user !== null,
            password: sharePassword,
            unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
            clientIp: request.ip,
          })
        : null
      const doc = await docs.get(user?.id ?? null, request.params.id, share)
      if (user) void docs.recordView(user.id, doc.id).catch(() => undefined)
      return doc
    },
  )

  // Update metadata (supports anonymous editor share links for title editing)
  app.patch<{ Params: { id: string }; Body: UpdateDocumentMetaRequest; Querystring: { shareToken?: string } }>(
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
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.headers['x-share-password'] as string | undefined
      const share = shareToken
        ? await shares.resolve(shareToken, {
            signedIn: user !== null,
            password: sharePassword,
            unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
            clientIp: request.ip,
          })
        : null
      if (!user && !share) throw new ApiProblem('signInRequired')
      return docs.updateMeta(user?.id ?? null, request.params.id, request.body, share, await auditActor(request, user?.id ?? null))
    },
  )

  // Save canonical Markdown content (also creates auto-snapshots & triggers search indexing)
  app.put<{ Params: { id: string }; Body: SaveDocumentContentRequest; Querystring: { shareToken?: string } }>(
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
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.headers['x-share-password'] as string | undefined
      const share = shareToken
        ? await shares.resolve(shareToken, {
            signedIn: user !== null,
            password: sharePassword,
            unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
            clientIp: request.ip,
          })
        : null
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
  app.get<{ Params: { id: string }; Querystring: { format?: string; shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id/export`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.reader(request, 'docs:read')
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = shareToken
        ? await shares.resolve(shareToken, {
            signedIn: user !== null,
            password: sharePassword,
            unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
            clientIp: request.ip,
          })
        : null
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

  // Favorites
  app.put<{ Params: { kind: string; id: string } }>(
    `${FAVORITES_PATH}/:kind/:id`,
    {
      config: routeAccess.authenticated(),
      schema: { params: { type: 'object', required: ['kind', 'id'], properties: { kind: { type: 'string', enum: ['doc', 'space'] }, id: uuid } } },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'favorites:write')
      await docs.toggleFavorite(user.id, request.params.kind as 'doc' | 'space', request.params.id, true)
      return reply.status(204).send()
    },
  )

  app.delete<{ Params: { kind: string; id: string } }>(
    `${FAVORITES_PATH}/:kind/:id`,
    {
      config: routeAccess.authenticated(),
      schema: { params: { type: 'object', required: ['kind', 'id'], properties: { kind: { type: 'string', enum: ['doc', 'space'] }, id: uuid } } },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'favorites:write')
      await docs.toggleFavorite(user.id, request.params.kind as 'doc' | 'space', request.params.id, false)
      return reply.status(204).send()
    },
  )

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
            includeReview: { type: 'boolean' },
            role: { type: 'string', enum: ['viewer', 'commenter', 'editor'] },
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

  // Resolve a share link token
  app.post<{ Params: { token: string }; Body: { password?: string; pageId?: string } }>(
    `${SHARES_RESOLVE_PATH}/:token/resolve`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['token'], properties: { token: filled(120) } },
        body: { type: 'object', additionalProperties: false, properties: { password: optionalText(128), pageId: uuid } },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.reader(request, 'docs:read')
      const grant = await shares.resolve(request.params.token, {
        signedIn: user !== null,
        password: request.body?.password,
        unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
        clientIp: request.ip,
      })
      if (!grant.documentId) throw new ApiProblem('shareNotFound')
      const id = request.body.pageId ?? grant.documentId
      if (!(grant.coveredIds?.has(id) ?? grant.documentId === id)) throw new ApiProblem('documentNotFound')
      const doc = await docs.get(user?.id ?? null, id, grant)
      const guest = await loadReader(db, null)
      const pages = grant.coveredIds
        ? (await scopedPages(db, grant.documentId, { reach: 'subtree' }))
          .filter(p => grant.coveredIds!.has(p.id) && readablePage(withShareGrant(guest, grant, p), p))
          .map(p => ({ id: p.id, title: p.title, parentId: p.id === grant.documentId ? null : p.parentId }))
        : [{ id: doc.id, title: doc.title, parentId: null }]
      // A media URL carries only an identifier. The credential stays in a
      // short-lived HttpOnly cookie, and the server rechecks it on each read.
      reply.setCookie(`${SHARE_UNLOCK_COOKIE}_media_${grant.id}`, request.params.token, {
        ...shareCookieOpts, maxAge: 12 * 60 * 60,
      })
      if (grant.unlockProof) {
        reply.setCookie(SHARE_UNLOCK_COOKIE, grant.unlockProof, { ...shareCookieOpts, maxAge: 12 * 60 * 60 })
      }
      const { unlockProof: _omit, coveredIds: _ids, ...publicGrant } = grant
      return { grant: publicGrant, pages, document: doc }
    },
  )
}
