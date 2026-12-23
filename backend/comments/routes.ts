import type { FastifyInstance } from 'fastify'
import { DOCS_PATH } from '#shared/documents.ts'
import type { Authentication } from '../auth/authentication.ts'
import { filled, optionalText, uuid } from '../schemas.ts'
import type { CommentRepository, SyncedThreadPayload } from './repository.ts'

export function commentRoutes(
  app: FastifyInstance,
  { comments, authn }: { comments: CommentRepository; authn: Authentication },
) {
  app.get<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/comments`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'docs:read')
      return { threads: await comments.list(user?.id ?? null, request.params.id) }
    },
  )

  app.put<{ Params: { id: string }; Body: { threads: SyncedThreadPayload[] } }>(
    `${DOCS_PATH}/:id/comments/sync`,
    {
      bodyLimit: 2 * 1024 * 1024,
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          required: ['threads'],
          properties: { threads: { type: 'array', maxItems: 500 } },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'comments:write')
      await comments.syncFromEditor(user.id, user.name, request.params.id, request.body.threads)
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string }; Body: { quoteText?: string; color?: string; body: string } }>(
    `${DOCS_PATH}/:id/comments`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['body'],
          properties: {
            quoteText: optionalText(2000),
            color: optionalText(32),
            body: filled(10_000),
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'comments:write')
      return reply.status(201).send(await comments.createThread(user.id, user.name, request.params.id, request.body))
    },
  )

  app.post<{ Params: { id: string; threadId: string }; Body: { body: string } }>(
    `${DOCS_PATH}/:id/comments/:threadId/replies`,
    {
      schema: {
        params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } },
        body: { type: 'object', additionalProperties: false, required: ['body'], properties: { body: filled(10_000) } },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'comments:write')
      return reply.status(201).send(await comments.addReply(user.id, user.name, request.params.id, request.params.threadId, request.body.body))
    },
  )

  app.patch<{ Params: { id: string; threadId: string }; Body: { status: 'open' | 'resolved' } }>(
    `${DOCS_PATH}/:id/comments/:threadId`,
    {
      schema: {
        params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } },
        body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: ['open', 'resolved'] } } },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'comments:write')
      await comments.setStatus(user.id, request.params.id, request.params.threadId, request.body.status)
      return reply.status(204).send()
    },
  )

  app.delete<{ Params: { id: string; threadId: string } }>(
    `${DOCS_PATH}/:id/comments/:threadId`,
    { schema: { params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'comments:write')
      await comments.deleteThread(user.id, request.params.id, request.params.threadId)
      return reply.status(204).send()
    },
  )
}
