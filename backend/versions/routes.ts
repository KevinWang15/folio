import type { FastifyInstance } from 'fastify'
import { DOCS_PATH } from '#shared/documents.ts'
import { actorFromRequest } from '../audit.ts'
import { cookieNames, type Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { filled, optionalText, uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import type { VersionRepository } from './repository.ts'

export function versionRoutes(
  app: FastifyInstance,
  { versions, shares, authn, secure }: { versions: VersionRepository; shares: ShareRepository; authn: Authentication; secure: boolean },
) {
  const { shareUnlock: SHARE_UNLOCK_COOKIE } = cookieNames(secure)

  function resolveShareFrom(
    request: { query?: { shareToken?: string; sharePassword?: string }; headers: Record<string, unknown>; cookies: Record<string, string | undefined>; ip: string },
    signedIn: boolean,
  ) {
    const shareToken = request.query?.shareToken ?? (request.headers['x-share-token'] as string | undefined)
    const sharePassword = request.query?.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
    return shares.resolveOptional(shareToken, {
      signedIn,
      password: sharePassword,
      unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
      clientIp: request.ip,
    })
  }

  app.get<{ Params: { id: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id/versions`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await resolveShareFrom(request, user !== null)
      return { versions: await versions.list(user?.id ?? null, request.params.id, share) }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string; shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id/versions/diff`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            from: uuid,
            to: uuid,
            shareToken: { type: 'string', maxLength: 120 },
            sharePassword: { type: 'string', maxLength: 128 },
          },
        },
      },
    },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await resolveShareFrom(request, user !== null)
      return versions.diff(
        user?.id ?? null,
        request.params.id,
        request.query.from || null,
        request.query.to || null,
        share,
      )
    },
  )

  app.get<{ Params: { id: string; versionId: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id/versions/:versionId`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id', 'versionId'], properties: { id: uuid, versionId: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await resolveShareFrom(request, user !== null)
      return versions.get(user?.id ?? null, request.params.id, request.params.versionId, share)
    },
  )

  app.post<{ Params: { id: string }; Body: { label: string; description?: string; markdown?: string; title?: string } }>(
    `${DOCS_PATH}/:id/versions`,
    {
      config: routeAccess.authenticated(),
      bodyLimit: 4 * 1024 * 1024,
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['label'],
          properties: {
            label: filled(120),
            description: optionalText(500),
            title: optionalText(240),
            markdown: { type: 'string', maxLength: 2_000_000 },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'versions:write')
      return reply.status(201).send(await versions.createNamed(user.id, request.params.id, request.body))
    },
  )

  app.post<{ Params: { id: string; versionId: string } }>(
    `${DOCS_PATH}/:id/versions/:versionId/restore`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'versionId'], properties: { id: uuid, versionId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'versions:write')
      const caller = await authn.caller(request)
      const impId = caller?.via === 'session' ? caller.impersonator?.id : undefined
      return versions.restore(user.id, request.params.id, request.params.versionId, actorFromRequest(request, user.id, impId))
    },
  )
}
