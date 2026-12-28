import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import fastifyCookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { DOCS_PATH, SHARES_RESOLVE_PATH } from '#shared/documents.ts'
import type { ErrorAnswer } from '#shared/errors.ts'
import type { Config } from './config.ts'
import type { Database } from './db.ts'
import { auditRoutes } from './audit.ts'
import { ApiProblem } from './errors.ts'
import { createAccess } from './access/access.ts'
import { accessRoutes } from './access/routes.ts'
import { createAccessService } from './access/service.ts'
import { aiRoutes } from './ai/routes.ts'
import { attachmentRoutes } from './attachments/routes.ts'
import { createDiskAttachmentStorage, createS3AttachmentStorage } from './attachments/storage.ts'
import { createAccounts, type Accounts } from './auth/accounts.ts'
import { createAuthentication, type Authentication } from './auth/authentication.ts'
import { createOidcSignIn } from './auth/oidc.ts'
import { registerRouteAuthz, routeAccess, type RegisteredRouteRecord } from './auth/routeAuthz.ts'
import { authRoutes } from './auth/routes.ts'
import { signupRoutes } from './auth/signup.ts'
import { createCollabHub, type CollabHub } from './collab/server.ts'
import { createCommentRepository } from './comments/repository.ts'
import { commentRoutes } from './comments/routes.ts'
import { createDocumentRepository } from './documents/repository.ts'
import { documentRoutes } from './documents/routes.ts'
import { mcpRoutes } from './mcp/routes.ts'
import { createWebPushService, ensureVapidKeypair, vapidSubjectOf, type WebPushService } from './notifications/push.ts'
import { pushRoutes } from './notifications/pushRoutes.ts'
import { createNotificationRepository } from './notifications/repository.ts'
import { notificationRoutes } from './notifications/routes.ts'
import { createEmbedder } from './search/embeddings.ts'
import { createFallbackSearch, createFolioSearch, type FolioSearch } from './search/index.ts'
import { searchRoutes } from './search/routes.ts'
import { createIndexSync, type IndexSync } from './search/sync.ts'
import { settingsRoutes } from './settings/routes.ts'
import { createShareRepository } from './shares/repository.ts'
import { sharingRoutes } from './shares/invitations.ts'
import { createSpaceRepository } from './spaces/repository.ts'
import { spaceRoutes } from './spaces/routes.ts'
import { createTokenRepository, type TokenRepository } from './tokens/repository.ts'
import { tokenRoutes } from './tokens/routes.ts'
import { createVersionRepository } from './versions/repository.ts'
import { versionRoutes } from './versions/routes.ts'

export interface FolioApp {
  app: FastifyInstance
  collab: CollabHub
  search: FolioSearch
  sync: IndexSync
  authn: Authentication
  accounts: Accounts
  tokens: TokenRepository
  webPush?: WebPushService
  registeredRoutes: readonly RegisteredRouteRecord[]
  reindexAll(): Promise<void>
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function scrubSensitiveUrl(url: string | undefined): string {
  if (!url) return ''
  // Query strings can contain private search terms, filenames and credentials.
  return url.split('?')[0].replace(/(\/s\/)[^/]+/, '$1[redacted]')
}

export function renderIndexHtml(html: string, prefix: string): string {
  const baseWithSlash = prefix ? `${prefix}/` : '/'
  const escaped = baseWithSlash.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return html
    .replace(/(\s(?:src|href)=")\.\//g, `$1${escaped}`)
    .replace(/<meta name="base-path" content="[^"]*"\s*\/?>/, `<meta name="base-path" content="${escaped}" />`)
}

function llmsTxt(site: string): string {
  return `# Folio — Collaborative Docs & Knowledge Base

Folio is a private collaborative Markdown workspace with RBAC, real-time editing, version history, hybrid lexical + semantic search, MCP tools, and client-side plugins.

## Authentication
- Browser sessions use HttpOnly SameSite=Lax cookies (OIDC SSO or local password at \`POST /api/session/password\`).
- API & MCP clients use Personal Access Tokens (\`Authorization: Bearer flpat_...\`) created in \`${site}/settings/tokens\`.
- Effective permissions are the intersection of the user's live RBAC grants and the PAT's resource scopes (\`docs\`, \`spaces\`, \`versions\`, \`comments\`, \`shares\`, \`attachments\`, \`favorites\`, \`notifications\`, \`access\`, \`settings\`, \`ai\`).

## MCP Endpoint (Streamable HTTP)
- Endpoint: \`POST ${site}/mcp\`
- Tools: \`whoami\`, \`search_documents\`, \`list_documents\`, \`list_spaces\`, \`get_space_tree\`, \`create_space\`, \`read_document\`, \`create_document\`, \`update_document\`, \`patch_document\`, \`move_document\`, \`trash_document\`, \`list_document_versions\`, \`get_document_version\`, \`diff_document_versions\`, \`list_document_comments\`, \`add_document_comment\`, \`reply_to_comment\`, \`resolve_comment\`.

## Core REST Endpoints
- Session: \`GET /api/session\`, \`POST /api/session/password\`, \`DELETE /api/session\`
- Spaces: \`GET /api/spaces\`, \`GET /api/spaces/:id/tree\`, \`POST /api/spaces\`
- Documents: \`GET ${DOCS_PATH}\`, \`GET ${DOCS_PATH}/:id\`, \`POST ${DOCS_PATH}\`, \`PUT ${DOCS_PATH}/:id/content\`, \`PATCH ${DOCS_PATH}/:id\`, \`POST ${DOCS_PATH}/:id/move\`, \`DELETE ${DOCS_PATH}/:id\`
- Versions: \`GET ${DOCS_PATH}/:id/versions\`, \`GET ${DOCS_PATH}/:id/versions/:versionId\`, \`GET ${DOCS_PATH}/:id/versions/diff\`, \`POST ${DOCS_PATH}/:id/versions/:versionId/restore\`
- Comments: \`GET ${DOCS_PATH}/:id/comments\`, \`POST ${DOCS_PATH}/:id/comments\`, \`POST ${DOCS_PATH}/:id/comments/:threadId/replies\`, \`PATCH or DELETE ${DOCS_PATH}/:id/comments/:threadId\`, \`PATCH or DELETE ${DOCS_PATH}/:id/comments/:threadId/messages/:messageId\`
- Sharing uses \`POST ${DOCS_PATH}/:id/shares\` for links and \`POST ${SHARES_RESOLVE_PATH}\` for a link session. Only open trusted links. Never echo link credentials.
- Current pages and files require \`doc.read\`. History, comments and live collaboration also require \`doc.review\`. Files always use their owning document for authorization.
- Search: \`GET /api/search?q=...&type=document|space|comment|org&limit=24\`
- Access & Audit: \`GET /api/org\`, \`GET /api/access/users\`, \`GET /api/access/roles\`, \`GET /api/access/groups\`, \`GET /api/access/bindings\`, \`GET /api/access/explain\`, \`GET /api/audit\`

## Browser Plugins (\`apiVersion: 1\`)
- Manage ZIP plugins locally in \`${site}/plugins\` (safe mode always available even if a plugin fails).
- Host imports available from \`@folio/host\`: \`api\`, \`notify\`, \`navigate\`, \`getLocation\`, \`docPath\`, \`spacePath\`, \`useSession\`, \`useWorkspace\`, \`Icons\`.
- Supported hooks: \`boot.stockCss\`, \`app.routes\`, \`shell.topbarActions\`, \`shell.overlays\`, \`editor.toolbarActions\`, \`doc.sidebarPanels\`, \`notices.toast\`.
`
}

function contentSecurityPolicy(html: string | undefined, gatewayUrl?: string): string {
  const inlineScripts = [...(html ?? '').matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(([, source]) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`)
  const gatewayOrigin = gatewayUrl ? ` ${new URL(gatewayUrl).origin}` : ''
  return [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline' blob:",
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    `connect-src 'self' ws: wss: blob:${gatewayOrigin} https: http:`,
    ["script-src 'self' blob: 'wasm-unsafe-eval'", ...inlineScripts].join(' '),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ')
}

function isOriginAllowed(request: FastifyRequest, siteOrigin: string, allowedOrigins: readonly string[]): boolean {
  const origin = request.headers.origin
  if (!origin) return false
  if (origin === siteOrigin || allowedOrigins.includes(origin)) return true
  try {
    const parsed = new URL(origin)
    return request.headers.host !== undefined && parsed.origin === `${request.protocol}://${request.headers.host}`
  } catch {
    return false
  }
}

export async function createApp(options: {
  config: Config
  db: Database
  frontendRoot?: string
  logger?: boolean
  searchOverride?: FolioSearch
  plainHttpOidc?: boolean
  webPushOverride?: WebPushService | null
}): Promise<FolioApp> {
  const { config, db, frontendRoot, logger = false, searchOverride, plainHttpOidc = false, webPushOverride } = options
  const prefix = config.basePath
  const siteOrigin = new URL(config.site).origin
  const allowedOrigins = config.allowedOrigins ?? []
  const commit = process.env.APP_COMMIT ?? 'local'

  const app = Fastify({
    logger: logger
      ? {
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
          ],
          serializers: {
            req(request) {
              return {
                method: request.method,
                url: scrubSensitiveUrl(request.url),
                host: request.headers.host,
                remoteAddress: request.ip,
              }
            },
          },
        }
      : false,
    bodyLimit: 64 * 1024,
    trustProxy: config.trustProxy ?? false,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })

  const rawHtml = frontendRoot && existsSync(join(frontendRoot, 'index.html'))
    ? await readFile(join(frontendRoot, 'index.html'), 'utf8')
    : undefined
  const html = rawHtml ? renderIndexHtml(rawHtml, prefix) : undefined
  const csp = contentSecurityPolicy(html, config.aiGateway?.url)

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
        plainHttp: plainHttpOidc
          || (config.auth.issuer.protocol === 'http:' && (process.env.NODE_ENV !== 'production' || process.env.ALLOW_INSECURE_OIDC === 'true')),
      })
    : null

  const embedder = config.embeddings
    ? createEmbedder(config.embeddings, (err, msg) => app.log.warn(err, msg))
    : undefined
  const search: FolioSearch = searchOverride
    ?? (config.meilisearch
      ? createFolioSearch({ ...config.meilisearch, embedder })
      : createFallbackSearch(db))

  let syncRef: ReturnType<typeof createIndexSync> | null = null
  let collabRef: CollabHub | null = null

  const shares = createShareRepository(db, secureCookies, {
    onShareRevoked: shareId => {
      collabRef?.evictShare(shareId)
    },
  })

  let webPush: WebPushService | undefined
  if (webPushOverride !== undefined) {
    webPush = webPushOverride ?? undefined
  } else if (config.webPushEnabled !== false) {
    const vapid = await ensureVapidKeypair(db)
    webPush = createWebPushService({
      db,
      subject: vapidSubjectOf(config.site),
      vapidPublicKey: vapid.publicKey,
      vapidPrivateKey: vapid.privateKey,
      logger: app.log,
    })
  }
  app.addHook('onClose', async () => {
    webPush?.close()
  })

  const notifications = createNotificationRepository(db, {
    ...(webPush && { onNotify: userIds => webPush.wakeUsers(userIds) }),
  })
  const attachmentStorage = config.attachmentsS3
    ? createS3AttachmentStorage(config.attachmentsS3)
    : createDiskAttachmentStorage(config.attachmentsDir)

  const docs = createDocumentRepository(db, {
    deleteAttachmentObject: key => attachmentStorage.delete(key),
    onDocsChanged: event => {
      void syncRef?.syncDocs(event)
    },
    onTitleChanged: (id, title) => collab.rename(id, title),
    onDocEpochBumped: docId => {
      collab.evictRoom(docId, 'Document updated — resyncing')
    },
    onDocsEvicted: (docIds, reason) => {
      for (const id of docIds) collab.evictRoom(id, reason)
    },
  })

  const collab = createCollabHub({
    db,
    saveRoom: docs.saveRoom,
    authn,
    shares,
    site: config.site,
    basePath: prefix,
    secure: secureCookies,
    trustProxy: Boolean(config.trustProxy),
    onError: (err, msg) => app.log.error(err, msg),
  })
  collabRef = collab

  const spaces = createSpaceRepository(
    db,
    (spaceId, opts) => {
      void syncRef?.syncSpace(spaceId, opts)
    },
    {
      deleteAttachmentObject: key => attachmentStorage.delete(key),
      onDocsEvicted: (docIds, reason) => {
        for (const id of docIds) collab.evictRoom(id, reason)
      },
    },
  )

  const versions = createVersionRepository(db, {
    onRestored: docId => {
      collab.evictRoom(docId, 'Document restored — resyncing')
      void syncRef?.syncDocs({ docIds: [docId], includeComments: true })
    },
  })

  const comments = createCommentRepository(db, notifications, {
    onCommentsChanged: docId => {
      collab.commentsChanged(docId)
      void syncRef?.syncComments(docId)
    },
  })

  const accessService = createAccessService(db, accounts, {
    onOrgChanged: event => {
      void syncRef?.syncOrgs(event)
    },
    onBindingRemoved: id => collab.evictBinding(id),
    onAccessChanged: userId => {
      collab.evictUser(userId, 'Access updated')
    },
    onDocsChanged: docIds => {
      void syncRef?.syncDocs({ docIds })
    },
    onDocumentShared: event => {
      void notifications.notifyDocumentShared(event).catch(() => undefined)
    },
    deleteAttachmentObject: key => attachmentStorage.delete(key),
  })

  const sync = createIndexSync({ db, docs, spaces, comments, search }, app.log)
  syncRef = sync

  const reindexAll = () => sync.reindexAll()

  // Global security headers + request correlation + sliding session cookie renewal
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    reply.header('X-App-Commit', commit)
    reply.header('X-Request-Id', request.id)
    if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', csp)
    authn.applyRenewedSessionCookie(request, reply)
    return payload
  })

  // Fail-fast Bearer token validation + Origin/Sec-Fetch-Site/Referer CSRF protection on all
  // non-Bearer state-changing `/api/*` and `/mcp` requests (including pre-session login CSRF).
  const checkAllowedOrigin = (request: FastifyRequest) => isOriginAllowed(request, siteOrigin, allowedOrigins)
  app.addHook('onRequest', async request => {
    if (request.headers.authorization !== undefined) {
      await authn.caller(request)
      return
    }
    const rawPath = (request.url.split('?', 1)[0] ?? '').slice(prefix.length)
    const csrfProtected = rawPath.startsWith('/api/') || rawPath === '/mcp'
    if (!STATE_CHANGING.has(request.method) || !csrfProtected) return
    if (request.headers.origin !== undefined && !checkAllowedOrigin(request)) {
      throw new ApiProblem('badOrigin')
    }
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      throw new ApiProblem('badOrigin')
    }
    if (request.headers.origin === undefined && request.headers.referer !== undefined) {
      let refOk: boolean
      try {
        const refUrl = new URL(request.headers.referer)
        refOk = refUrl.origin === siteOrigin
          || allowedOrigins.includes(refUrl.origin)
          || (request.headers.host !== undefined && refUrl.origin === `${request.protocol}://${request.headers.host}`)
      } catch {
        refOk = false
      }
      if (!refOk) throw new ApiProblem('badOrigin')
    }
  })

  // Unified structured error handler (never leaks SQL / internal details; returns `code: 'internal'` on 500)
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
    if (fastifyErr.validation || fastifyErr.statusCode === 400) {
      return reply.status(400).send({
        code: 'invalidInput',
        error: fastifyErr.message ?? 'Invalid request body.',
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
      code: 'internal',
      error: 'Something went wrong.',
    } satisfies ErrorAnswer)
  })

  if (prefix) {
    // Redirect bare prefix (`/folio` -> `/folio/`) preserving query string.
    app.get(prefix, (request, reply) => {
      const qIdx = request.url.indexOf('?')
      return reply.redirect(`${prefix}/${qIdx >= 0 ? request.url.slice(qIdx) : ''}`, 308)
    })
    app.setNotFoundHandler((_request, reply) =>
      reply.status(404).send({ code: 'notFound', error: 'Not found' } satisfies ErrorAnswer),
    )
  }

  let readyCache: { ok: boolean; checkedAt: number } | null = null
  let readyInFlight: Promise<boolean> | null = null
  let registeredRoutes: RegisteredRouteRecord[] = []

  await app.register(async scope => {
    const authzRegistry = registerRouteAuthz(scope, authn, prefix)

    // Liveness endpoint (public, minimal)
    scope.get('/health', { config: routeAccess.public() }, async () => ({
      status: 'ok',
      commit,
      semanticSearch: search.semanticEnabled,
    }))

    // Agent-readable API & MCP documentation (public, contains zero private workspace data)
    scope.get('/llms.txt', { config: routeAccess.public() }, async (_request, reply) => {
      reply.header('Cache-Control', 'public, max-age=300')
      return reply.type('text/plain; charset=utf-8').send(llmsTxt(config.site))
    })

    // Readiness probe verifying live PostgreSQL connectivity (cached 5s + in-flight deduplicated)
    scope.get('/api/health/ready', { config: routeAccess.public() }, async (_request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const now = Date.now()
      if (readyCache && now - readyCache.checkedAt < 5_000) {
        return reply.status(readyCache.ok ? 200 : 503).send(
          readyCache.ok ? { status: 'ready', commit } : { status: 'unavailable' },
        )
      }
      if (!readyInFlight) {
        readyInFlight = (async () => {
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              db.query('SELECT 1'),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('DB readiness timeout')), 2_000)
                timer.unref()
              }),
            ])
            readyCache = { ok: true, checkedAt: Date.now() }
            return true
          } catch (err) {
            readyCache = { ok: false, checkedAt: Date.now() }
            scope.log.warn(err, 'Readiness check failed')
            return false
          } finally {
            if (timer) clearTimeout(timer)
            readyInFlight = null
          }
        })()
      }
      const ok = await readyInFlight
      return reply.status(ok ? 200 : 503).send(ok ? { status: 'ready', commit } : { status: 'unavailable' })
    })

    // Register domain routes under `prefix`
    authRoutes(scope, {
      db,
      accounts,
      signIn,
      signupEnabled: Boolean(config.signupMailer),
      secure: secureCookies,
      authn,
      access,
      prefix,
      onUserSessionsRevoked: userId => collab.evictUser(userId, 'Signed out'),
    })
    if (config.signupMailer) {
      signupRoutes(scope, { db, accounts, authn, secure: secureCookies, site: config.site, send: config.signupMailer })
    }
    tokenRoutes(scope, { db, tokens, authn, access })
    accessRoutes(scope, { service: accessService, authn })
    auditRoutes(scope, { db, authn, access })
    spaceRoutes(scope, { spaces, authn })
    sharingRoutes(scope, { db, service: accessService, authn, send: config.signupMailer, site: config.site })
    documentRoutes(scope, { db, docs, shares, authn, site: config.site, secure: secureCookies })
    versionRoutes(scope, { versions, shares, authn })
    commentRoutes(scope, { comments, shares, authn })
    attachmentRoutes(scope, { db, authn, shares, storage: attachmentStorage })
    notificationRoutes(scope, { notifications, authn })
    pushRoutes(scope, { ...(webPush && { webPush }), notifications, access, authn })
    searchRoutes(scope, { db, search, authn, access, reindexAll, syncStatus: () => sync.status() })
    settingsRoutes(scope, { db, authn, access })
    aiRoutes(scope, { db, aiGateway: config.aiGateway, authn, access })
    mcpRoutes(scope, { site: config.site, prefix, version: commit, authn, isAllowedOrigin: checkAllowedOrigin })

    // Production static assets + SPA history fallback
    if (frontendRoot && existsSync(frontendRoot) && html) {
      await scope.register(fastifyStatic, {
        root: frontendRoot,
        wildcard: false,
        cacheControl: false,
        index: false,
        setHeaders: (reply, filePath) => {
          const immutable = relative(frontendRoot, filePath).startsWith(`assets${sep}`)
          reply.header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
        },
      })
      const sendSpa = (url: string, reply: FastifyReply) => {
        if (url === '/login' || url === '/signup' || url === '/plugins') {
          reply.header('X-Robots-Tag', 'noindex, nofollow')
        }
        reply.header('Vary', 'Accept')
        reply.header('Cache-Control', 'no-cache')
        return reply.type('text/html; charset=utf-8').send(html)
      }
      scope.get('/', (_request, reply) => sendSpa('/', reply))
      scope.setNotFoundHandler((request, reply) => {
        const url = (request.url.split('?')[0] ?? '/').slice(prefix.length) || '/'
        const lastSegment = url.split('/').pop() ?? ''
        const looksLikeFile = lastSegment.includes('.')
        if (
          (request.method !== 'GET' && request.method !== 'HEAD')
          || looksLikeFile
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
        return sendSpa(url, reply)
      })
    } else {
      scope.setNotFoundHandler((_request, reply) =>
        reply.status(404).send({ code: 'notFound', error: 'Not found' } satisfies ErrorAnswer),
      )
    }

    scope.addHook('onReady', async () => {
      registeredRoutes = authzRegistry.getRegisteredRoutes()
    })
  }, { prefix })

  await app.ready()

  return { app, collab, search, sync, authn, accounts, tokens, ...(webPush && { webPush }), registeredRoutes, reindexAll }
}
