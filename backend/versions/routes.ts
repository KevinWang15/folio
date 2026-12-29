import type { FastifyInstance } from 'fastify'
import { DOCS_PATH } from '#shared/documents.ts'
import { auditActor } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { filled, idParams, optionalText, shareQuery, uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import type { VersionRepository } from './repository.ts'

const versionParams = { type: 'object', required: ['id', 'versionId'], properties: { id: uuid, versionId: uuid } } as const

export function versionRoutes(
  app: FastifyInstance,
  { versions, shares, authn }: { versions: VersionRepository; shares: ShareRepository; authn: Authentication },
) {
  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/versions`,
    { config: routeAccess.reader(), schema: { params: idParams, querystring: shareQuery } },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await shares.forRequest(request, user !== null)
      return { versions: await versions.list(user?.id ?? null, request.params.id, share) }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string; shareRef?: string } }>(
    `${DOCS_PATH}/:id/versions/diff`,
    {
      config: routeAccess.reader(),
      schema: {
        params: idParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            from: uuid,
            to: uuid,
            shareRef: uuid,
          },
        },
      },
    },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await shares.forRequest(request, user !== null)
      return versions.diff(
        user?.id ?? null,
        request.params.id,
        request.query.from || null,
        request.query.to || null,
        share,
      )
    },
  )

  app.get<{ Params: { id: string; versionId: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/versions/:versionId`,
    { config: routeAccess.reader(), schema: { params: versionParams, querystring: shareQuery } },
    async request => {
      const user = await authn.reader(request, 'versions:read')
      const share = await shares.forRequest(request, user !== null)
      return versions.get(user?.id ?? null, request.params.id, request.params.versionId, share)
    },
  )

  app.post<{ Params: { id: string }; Querystring: { shareRef?: string }; Body: { label: string; description?: string } }>(
    `${DOCS_PATH}/:id/versions`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: idParams,
        querystring: shareQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['label'],
          properties: {
            label: filled(120),
            description: optionalText(500),
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'versions:write')
      return reply.status(201).send(await versions.createNamed(user.id, request.params.id, request.body, await shares.forRequest(request, true)))
    },
  )

  app.post<{ Params: { id: string; versionId: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/versions/:versionId/restore`,
    { config: routeAccess.authenticated(), schema: { params: versionParams, querystring: shareQuery } },
    async request => {
      const user = await authn.require(request, 'versions:write')
      return versions.restore(user.id, request.params.id, request.params.versionId, await auditActor(authn, request), await shares.forRequest(request, true))
    },
  )
}
