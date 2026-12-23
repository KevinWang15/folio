import type { FastifyInstance } from 'fastify'
import { DOCS_PATH } from '#shared/documents.ts'
import type { Authentication } from '../auth/authentication.ts'
import { filled, optionalText, uuid } from '../schemas.ts'
import type { VersionRepository } from './repository.ts'

export function versionRoutes(
  app: FastifyInstance,
  { versions, authn }: { versions: VersionRepository; authn: Authentication },
) {
  app.get<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/versions`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return { versions: await versions.list(user?.id ?? null, request.params.id) }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>(
    `${DOCS_PATH}/:id/versions/diff`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return versions.diff(
        user?.id ?? null,
        request.params.id,
        request.query.from || null,
        request.query.to || null,
      )
    },
  )

  app.get<{ Params: { id: string; versionId: string } }>(
    `${DOCS_PATH}/:id/versions/:versionId`,
    { schema: { params: { type: 'object', required: ['id', 'versionId'], properties: { id: uuid, versionId: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return versions.get(user?.id ?? null, request.params.id, request.params.versionId)
    },
  )

  app.post<{ Params: { id: string }; Body: { label: string; description?: string; markdown?: string; title?: string } }>(
    `${DOCS_PATH}/:id/versions`,
    {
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
    { schema: { params: { type: 'object', required: ['id', 'versionId'], properties: { id: uuid, versionId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'versions:write')
      return versions.restore(user.id, request.params.id, request.params.versionId)
    },
  )
}
