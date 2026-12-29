import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { COMMENT_MAX_LENGTH, DOCS_PATH, type CommentAnchor, type CommentOverlap, type CommentStatus, type MentionResponse } from '#shared/documents.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { filled, idParams, optionalText, shareQuery, uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import { GUEST_NAME, type CommentMutation, type CommentRepository } from './repository.ts'

const threadParams = {
  type: 'object', required: ['id', 'threadId'], properties: { id: uuid, threadId: filled(120) },
}
const messageParams = {
  type: 'object', required: ['id', 'threadId', 'messageId'],
  properties: { ...threadParams.properties, messageId: filled(120) },
}
const messageBody = {
  type: 'object', additionalProperties: false, required: ['body'], properties: { body: filled(COMMENT_MAX_LENGTH) },
}
const color = { type: 'string', enum: ['yellow', 'green', 'blue', 'pink', 'purple'] }
const index = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const positionId = {
  type: 'object', additionalProperties: false, required: ['client', 'clock'], properties: { client: index, clock: index },
}
const position = {
  type: 'object', additionalProperties: false,
  properties: { type: positionId, tname: { const: 'prosemirror' }, item: positionId, assoc: { type: 'integer' } },
}
const overlap = {
  type: 'object', additionalProperties: false, required: ['mode', 'threads'],
  properties: {
    mode: { type: 'string', enum: ['replace', 'merge'] },
    threads: {
      type: 'array', minItems: 1, maxItems: 100,
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'updatedAt'],
        properties: { id: filled(120), updatedAt: filled(40) },
      },
    },
  },
}
const anchor = {
  type: 'object', additionalProperties: false, required: ['epoch', 'textBefore', 'textAfter'],
  properties: {
    epoch: index, offsetHint: index, textBefore: optionalText(500), textAfter: optionalText(500),
    range: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: position, to: position } },
  },
}

type DocRequest = { Params: { id: string }; Querystring: { shareRef?: string } }
type ThreadRequest = DocRequest & { Params: { threadId: string } }
type MessageRequest = ThreadRequest & { Params: { messageId: string } }

export function commentRoutes(
  app: FastifyInstance,
  { comments, shares, authn }: { comments: CommentRepository; shares: ShareRepository; authn: Authentication },
) {
  app.get<{ Params: { id: string }; Querystring: { q?: string; shareRef?: string } }>(
    `${DOCS_PATH}/:id/mentions`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: idParams,
        querystring: { type: 'object', additionalProperties: false, properties: { q: optionalText(64), shareRef: uuid } },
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
    { config: routeAccess.reader(), schema: { params: idParams, querystring: shareQuery } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const user = await authn.reader(request, 'comments:read')
      const share = await shares.forRequest(request, user !== null)
      return { threads: await comments.list(user?.id ?? null, request.params.id, share) }
    },
  )

  async function mutate(request: FastifyRequest<DocRequest>, reply: FastifyReply, action: CommentMutation) {
    const user = await authn.reader(request, 'comments:write')
    const share = await shares.forRequest(request, user !== null)
    if (!user && !share) throw new ApiProblem('signInRequired')
    const actor = { id: user?.id ?? null, name: user?.name ?? GUEST_NAME }
    const result = await comments.mutate(actor, request.params.id, action, share)
    return result ? reply.status(201).send(result) : reply.status(204).send()
  }

  const path = `${DOCS_PATH}/:id/comments`
  const config = routeAccess.reader()
  app.post<DocRequest & { Body: { quoteText?: string; anchor?: CommentAnchor; overlap?: CommentOverlap; color?: string; body: string } }>(
    path,
    { config, schema: {
      params: idParams,
      querystring: shareQuery,
      body: { ...messageBody, properties: { ...messageBody.properties, quoteText: optionalText(2000), anchor, overlap, color } },
    } },
    (req, reply) => mutate(req, reply, { ...req.body, type: 'create' }),
  )
  app.post<ThreadRequest & { Body: { body: string } }>(
    path + '/:threadId/replies',
    { config, schema: { params: threadParams, querystring: shareQuery, body: messageBody } },
    (req, reply) => mutate(req, reply, { type: 'reply', threadId: req.params.threadId, body: req.body.body }),
  )
  app.patch<ThreadRequest & { Body: { status: CommentStatus } | { color: string } }>(
    path + '/:threadId',
    { config, schema: {
      params: threadParams,
      querystring: shareQuery,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1, maxProperties: 1,
        properties: { status: { type: 'string', enum: ['open', 'resolved'] }, color },
      },
    } },
    (req, reply) => mutate(req, reply, 'status' in req.body
      ? { type: 'status', threadId: req.params.threadId, status: req.body.status }
      : { type: 'color', threadId: req.params.threadId, color: req.body.color }),
  )
  app.delete<ThreadRequest>(
    path + '/:threadId',
    { config, schema: { params: threadParams, querystring: shareQuery } },
    (req, reply) => mutate(req, reply, { type: 'deleteThread', threadId: req.params.threadId }),
  )
  app.patch<MessageRequest & { Body: { body: string } }>(
    path + '/:threadId/messages/:messageId',
    { config, schema: { params: messageParams, querystring: shareQuery, body: messageBody } },
    (req, reply) => mutate(req, reply, {
      type: 'editMessage', threadId: req.params.threadId, messageId: req.params.messageId, body: req.body.body,
    }),
  )
  app.delete<MessageRequest>(
    path + '/:threadId/messages/:messageId',
    { config, schema: { params: messageParams, querystring: shareQuery } },
    (req, reply) => mutate(req, reply, {
      type: 'deleteMessage', threadId: req.params.threadId, messageId: req.params.messageId,
    }),
  )
}
