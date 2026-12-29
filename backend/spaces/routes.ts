import type { FastifyInstance } from 'fastify'
import { SPACES_PATH, type CreateSpaceRequest, type UpdateSpaceRequest } from '#shared/spaces.ts'
import { auditActor } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { filled, idParams, optionalText, uuid } from '../schemas.ts'
import type { SpaceRepository } from './repository.ts'

export function spaceRoutes(
  app: FastifyInstance,
  { spaces, authn }: { spaces: SpaceRepository; authn: Authentication },
) {
  app.get(SPACES_PATH, { config: routeAccess.reader() }, async request => {
    const user = await authn.reader(request, 'spaces:read')
    return { spaces: await spaces.list(user?.id ?? null) }
  })

  app.get(`${SPACES_PATH}/personal`, { config: routeAccess.authenticated() }, async request => {
    const user = await authn.require(request, 'spaces:read')
    return spaces.getPersonal(user.id)
  })

  app.get<{ Params: { id: string } }>(
    `${SPACES_PATH}/:id`,
    { config: routeAccess.reader(), schema: { params: idParams } },
    async request => {
      const user = await authn.reader(request, 'spaces:read')
      return spaces.get(user?.id ?? null, request.params.id)
    },
  )

  app.post<{ Body: CreateSpaceRequest }>(
    SPACES_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'orgNodeId'],
          properties: {
            name: filled(120),
            slug: optionalText(80),
            description: optionalText(500),
            icon: optionalText(60),
            orgNodeId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'spaces:write')
      return reply.status(201).send(await spaces.create(user.id, request.body, await auditActor(authn, request)))
    },
  )

  app.patch<{ Params: { id: string }; Body: UpdateSpaceRequest }>(
    `${SPACES_PATH}/:id`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: idParams,
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: filled(120),
            description: optionalText(500),
            icon: optionalText(60),
          },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'spaces:write')
      return spaces.update(user.id, request.params.id, request.body, await auditActor(authn, request))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${SPACES_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async (request, reply) => {
      const user = await authn.require(request, 'spaces:write')
      await spaces.remove(user.id, request.params.id, await auditActor(authn, request))
      return reply.status(204).send()
    },
  )
}
