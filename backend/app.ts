import { existsSync } from 'node:fs'
import fastifyCookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import type { ErrorAnswer } from '#shared/errors.ts'
import type { Config } from './config.ts'
import type { Database } from './db.ts'
import { ApiProblem } from './errors.ts'
import { createAccess } from './access/access.ts'
import { loadTree } from './access/load.ts'
import { accessRoutes } from './access/routes.ts'
import { createAccessService } from './access/service.ts'
import { aiRoutes } from './ai/routes.ts'
import { attachmentRoutes } from './attachments/routes.ts'
import { createAccounts } from './auth/accounts.ts'
import { createAuthentication, type Authentication } from './auth/authentication.ts'
import { createOidcSignIn } from './auth/oidc.ts'
import { authRoutes } from './auth/routes.ts'
import { createCollabHub, type CollabHub } from './collab/server.ts'
import { createCommentRepository } from './comments/repository.ts'
import { commentRoutes } from './comments/routes.ts'
import { createDocumentRepository } from './documents/repository.ts'
import { documentRoutes } from './documents/routes.ts'
import { mcpRoutes } from './mcp/routes.ts'
import { createNotificationRepository } from './notifications/repository.ts'
import { notificationRoutes } from './notifications/routes.ts'
import { createEmbedder } from './search/embeddings.ts'
import { createFolioSearch, createNullSearch, orgsForIndex, type FolioSearch } from './search/index.ts'
import { searchRoutes } from './search/routes.ts'
import { settingsRoutes } from './settings/routes.ts'
import { createShareRepository } from './shares/repository.ts'
import { createSpaceRepository } from './spaces/repository.ts'
import { spaceRoutes } from './spaces/routes.ts'
import { createTokenRepository } from './tokens/repository.ts'
import { tokenRoutes } from './tokens/routes.ts'
import { createVersionRepository } from './versions/repository.ts'
import { versionRoutes } from './versions/routes.ts'

export interface FolioApp {
  app: FastifyInstance
  collab: CollabHub
  search: FolioSearch
  authn: Authentication
  reindexAll(): Promise<void>
}

export async function createApp(options: {
  config: Config
  db: Database
  frontendRoot?: string
  logger?: boolean
  searchOverride?: FolioSearch
  plainHttpOidc?: boolean
}): Promise<FolioApp> {
  const { config, db, frontendRoot, logger = false, searchOverride, plainHttpOidc = false } = options

  const app = Fastify({
    logger,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: config.trustProxy ?? false,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })

  await app.register(fastifyCookie)

  const accounts = createAccounts(db)
  const tokens = createTokenRepository(db)
  const access = createAccess(db)
  const secureCookies = config.auth ? config.auth.redirectUri.protocol === 'https:' : config.site.startsWith('https://')
  const authn = createAuthentication({
    accounts,
    tokens,
    secure: secureCookies,
    mayImpersonate: userId => access.mayImpersonate(userId),
  })
  const signIn = config.auth
    ? createOidcSignIn(config.auth, {
        plainHttp: plainHttpOidc || config.auth.issuer.protocol === 'http:',
      })
    : null

  const embedder = config.embeddings
    ? createEmbedder(config.embeddings, (err, msg) => app.log.warn(err, msg))
    : undefined
  const search: FolioSearch = searchOverride
    ?? (config.meilisearch
      ? createFolioSearch({ ...config.meilisearch, embedder })
      : createNullSearch())

  const shares = createShareRepository(db)
  const collab = createCollabHub({ db, authn, shares })
  const notifications = createNotificationRepository(db)

  const docs = createDocumentRepository(db, {
    onDocChanged: (docId, deleted) => {
      if (deleted) {
        void search.removeDocuments([docId]).catch(() => undefined)
        void search.removeCommentsForDocument(docId).catch(() => undefined)
      } else {
        void docs.getIndexed(docId)
          .then(rec => (rec ? search.putDocuments([rec]) : undefined))
          .catch(() => undefined)
      }
    },
    onDocEpochBumped: docId => {
      collab.evictRoom(docId)
    },
  })

  const spaces = createSpaceRepository(db, (spaceId, deleted) => {
    if (deleted) {
      void search.removeSpaces([spaceId]).catch(() => undefined)
    } else {
      void spaces.listAllForIndex()
        .then(all => {
          const hit = all.find(s => s.id === spaceId)
          return hit ? search.putSpaces([hit]) : undefined
        })
        .catch(() => undefined)
    }
  })

  const versions = createVersionRepository(db, docs, {
    onRestored: docId => {
      void docs.getIndexed(docId)
        .then(rec => (rec ? search.putDocuments([rec]) : undefined))
        .catch(() => undefined)
    },
  })

  const comments = createCommentRepository(db, notifications, {
    onCommentsChanged: docId => {
      void search.removeCommentsForDocument(docId)
        .then(() => comments.listForDocumentIndex(docId))
        .then(list => search.putComments(list))
        .catch(() => undefined)
    },
  })

  const accessService = createAccessService(db, accounts, () => {
    void loadTree(db)
      .then(tree => search.putOrgs(orgsForIndex(tree)))
      .catch(() => undefined)
  })

  async function reindexAll(): Promise<void> {
    const [allDocs, allSpaces, allComments, tree] = await Promise.all([
      docs.listAllForIndex(),
      spaces.listAllForIndex(),
      comments.listAllForIndex(),
      loadTree(db),
    ])
    await search.reindexAll({
      documents: allDocs,
      spaces: allSpaces,
      comments: allComments,
      orgs: orgsForIndex(tree),
    })
  }

  // Sliding session cookie renewal
  app.addHook('onSend', async (request, reply, payload) => {
    authn.applyRenewedSessionCookie(request, reply)
    return payload
  })

  // Unified structured error handler
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiProblem) {
      if (error.headers) {
        for (const [k, v] of Object.entries(error.headers)) reply.header(k, v)
      }
      return reply.status(error.status).send({
        code: error.code,
        error: error.message,
        ...(error.detail && { detail: error.detail }),
      } satisfies ErrorAnswer)
    }
    const fastifyErr = error as { statusCode?: number; validation?: unknown; message?: string }
    if (fastifyErr.validation) {
      return reply.status(400).send({
        code: 'invalidInput',
        error: fastifyErr.message ?? 'Validation error.',
      } satisfies ErrorAnswer)
    }
    if (fastifyErr.statusCode === 413) {
      return reply.status(413).send({
        code: 'payloadTooLarge',
        error: 'Request payload is too large.',
      } satisfies ErrorAnswer)
    }
    if (fastifyErr.statusCode === 415) {
      return reply.status(415).send({
        code: 'unsupportedMediaType',
        error: 'Unsupported media type.',
      } satisfies ErrorAnswer)
    }
    request.log.error(error, 'Unhandled server error')
    return reply.status(500).send({
      code: 'invalidInput',
      error: 'An unexpected server error occurred.',
    })
  })

  // Health endpoint (matches starter convention)
  app.get('/health', async () => ({
    status: 'ok',
    commit: process.env.APP_COMMIT ?? 'local',
    collab: collab.getStats(),
    semanticSearch: search.semanticEnabled,
  }))

  // Register domain routes
  authRoutes(app, {
    accounts,
    signIn,
    secure: secureCookies,
    authn,
    access,
    prefix: config.basePath,
    aiConfigured: Boolean(config.ai),
  })
  tokenRoutes(app, { tokens, authn, access })
  accessRoutes(app, { service: accessService, authn })
  spaceRoutes(app, { spaces, authn })
  documentRoutes(app, { docs, shares, authn, site: config.site })
  versionRoutes(app, { versions, shares, authn })
  commentRoutes(app, { comments, authn })
  attachmentRoutes(app, { db, authn, shares, attachmentsDir: config.attachmentsDir })
  notificationRoutes(app, { notifications, authn })
  searchRoutes(app, { search, authn, access, reindexAll })
  settingsRoutes(app, { db, authn, access })
  aiRoutes(app, { db, serverAiConfig: config.ai, authn, access, docs, spaces, versions, search })
  mcpRoutes(app, { site: config.site, version: '0.1.0' })

  // Production static assets + SPA history fallback
  if (frontendRoot && existsSync(frontendRoot)) {
    await app.register(fastifyStatic, { root: frontendRoot, wildcard: false })
    app.setNotFoundHandler((request, reply) => {
      const url = request.url.split('?')[0] ?? '/'
      if (
        request.method !== 'GET'
        || url.startsWith('/api/')
        || url === '/api'
        || url.startsWith('/oauth/')
        || url.startsWith('/mcp')
        || url.startsWith('/ws/')
        || url.startsWith('/assets/')
        || url.startsWith('/health')
      ) {
        return reply.status(404).send({ code: 'notFound', error: 'Not found' } satisfies ErrorAnswer)
      }
      return reply.sendFile('index.html')
    })
  }

  return { app, collab, search, authn, reindexAll }
}
