import type { FastifyInstance } from 'fastify'
import { COMMENT_MAX_LENGTH, DOCS_PATH, type MentionResponse } from '#shared/documents.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { filled, optionalText, uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import type { CommentRepository, SyncedThreadPayload } from './repository.ts'

const syncBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['threads'],
  properties: {
    threads: {
      type: 'array',
      maxItems: 500,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'messages'],
        properties: {
          id: filled(120),
          quoteText: optionalText(2000),
          anchor: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: true }] },
          color: optionalText(32),
          status: { type: 'string', enum: ['open', 'resolved'] },
          messages: {
            type: 'array',
            maxItems: 200,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'authorName', 'body'],
              properties: {
                id: filled(120),
                authorName: { type: 'string', maxLength: 120 },
                authorColor: optionalText(32),
                body: { type: 'string', maxLength: COMMENT_MAX_LENGTH },
                createdAt: optionalText(64),
              },
            },
          },
        },
      },
    },
  },
} as const

export function commentRoutes(
  app: FastifyInstance,
  { comments, shares, authn }: { comments: CommentRepository; shares: ShareRepository; authn: Authentication },
) {
  app.get<{ Params: { id: string }; Querystring: { q?: string; shareRef?: string } }>(
    `${DOCS_PATH}/:id/mentions`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        querystring: { type: 'object', properties: { q: optionalText(64), shareRef: uuid } },
      },
    },
    async (request, reply): Promise<MentionResponse> => {
      const user = await authn.require(request, 'comments:read')
      const share = await shares.forRequest(request, true)
      reply.header('Cache-Control', 'private, no-store')
      return { items: await comments.mentions(user.id, request.params.id, request.query.q ?? '', share) }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.reader(request, 'comments:read')
      const share = await shares.forRequest(request, user !== null)
      return { threads: await comments.list(user?.id ?? null, request.params.id, share) }
    },
  )

  app.put<{ Params: { id: string }; Body: { threads: SyncedThreadPayload[] }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments/sync`,
    {
      config: routeAccess.reader(),
      bodyLimit: 2 * 1024 * 1024,
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: syncBodySchema,
      },
    },
    async (request, reply) => {
      const user = await authn.reader(request, 'comments:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      await comments.syncFromEditor(user?.id ?? null, user?.name ?? 'Guest', request.params.id, request.body.threads, share)
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string }; Body: { quoteText?: string; color?: string; body: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['body'],
          properties: {
            quoteText: optionalText(2000),
            color: optionalText(32),
            body: filled(COMMENT_MAX_LENGTH),
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.reader(request, 'comments:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      return reply.status(201).send(
        await comments.createThread(user?.id ?? null, user?.name ?? 'Guest', request.params.id, request.body, share),
      )
    },
  )

  app.post<{ Params: { id: string; threadId: string }; Body: { body: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments/:threadId/replies`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } },
        body: { type: 'object', additionalProperties: false, required: ['body'], properties: { body: filled(COMMENT_MAX_LENGTH) } },
      },
    },
    async (request, reply) => {
      const user = await authn.reader(request, 'comments:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      return reply.status(201).send(
        await comments.addReply(user?.id ?? null, user?.name ?? 'Guest', request.params.id, request.params.threadId, request.body.body, share),
      )
    },
  )

  app.patch<{ Params: { id: string; threadId: string }; Body: { status: 'open' | 'resolved' }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments/:threadId`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } },
        body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: ['open', 'resolved'] } } },
      },
    },
    async (request, reply) => {
      const user = await authn.reader(request, 'comments:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      await comments.setStatus(user?.id ?? null, request.params.id, request.params.threadId, request.body.status, share)
      return reply.status(204).send()
    },
  )

  app.delete<{ Params: { id: string; threadId: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/comments/:threadId`,
    { config: routeAccess.reader(), schema: { params: { type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) } } } },
    async (request, reply) => {
      const user = await authn.reader(request, 'comments:write')
      const share = await shares.forRequest(request, user !== null)
      if (!user && !share) throw new ApiProblem('signInRequired')
      await comments.deleteThread(user?.id ?? null, request.params.id, request.params.threadId, share)
      return reply.status(204).send()
    },
  )
}
