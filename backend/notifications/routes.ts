import type { FastifyInstance } from 'fastify'
import {
  NOTIFICATION_LIMIT_MAX,
  NOTIFICATIONS_DELETE_PATH,
  NOTIFICATIONS_PATH,
  NOTIFICATIONS_READ_ALL_PATH,
  type DeleteNotificationsBody,
  type NotificationsResponse,
} from '#shared/notifications.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { uuid } from '../schemas.ts'
import type { NotificationRepository } from './repository.ts'

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: uuid },
} as const

const listQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unread: { type: 'string', enum: ['1', '0', 'true', 'false'] },
    limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
  },
} as const

const deleteManyBody = {
  type: 'object',
  additionalProperties: false,
  required: ['ids'],
  properties: {
    ids: {
      type: 'array',
      minItems: 1,
      maxItems: NOTIFICATION_LIMIT_MAX,
      uniqueItems: true,
      items: uuid,
    },
  },
} as const

export function notificationRoutes(
  app: FastifyInstance,
  { notifications, authn }: { notifications: NotificationRepository; authn: Authentication },
) {
  app.get<{ Querystring: { unread?: string; limit?: string } }>(
    NOTIFICATIONS_PATH,
    { config: routeAccess.authenticated(), schema: { querystring: listQuery } },
    async (request, reply): Promise<NotificationsResponse> => {
      const user = await authn.require(request, 'notifications:read')
      reply.header('Cache-Control', 'no-store')
      const unreadOnly = request.query.unread === '1' || request.query.unread === 'true'
      const parsedLimit = request.query.limit !== undefined ? Number(request.query.limit) : undefined
      if (parsedLimit !== undefined && (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > NOTIFICATION_LIMIT_MAX)) {
        throw new ApiProblem('invalidInput', { detail: `limit must be between 1 and ${NOTIFICATION_LIMIT_MAX}.` })
      }
      return notifications.list(user.id, {
        unreadOnly,
        ...(parsedLimit !== undefined && { limit: parsedLimit }),
      })
    },
  )

  app.post(
    NOTIFICATIONS_READ_ALL_PATH,
    { config: routeAccess.authenticated() },
    async (request, reply) => {
      const user = await authn.require(request, 'notifications:write')
      await notifications.markAllRead(user.id)
      return reply.status(204).send()
    },
  )

  const markReadHandler = async (
    request: { params: { id: string } } & Parameters<Authentication['require']>[0],
    reply: { status(code: number): { send(): unknown } },
  ) => {
    const user = await authn.require(request, 'notifications:write')
    const found = await notifications.setRead(user.id, request.params.id, true)
    if (!found) throw new ApiProblem('notificationNotFound')
    return reply.status(204).send()
  }

  app.put<{ Params: { id: string } }>(
    `${NOTIFICATIONS_PATH}/:id/read`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    markReadHandler,
  )

  // Backwards-compatible alias for marking a single notification read
  app.post<{ Params: { id: string } }>(
    `${NOTIFICATIONS_PATH}/:id/read`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    markReadHandler,
  )

  app.delete<{ Params: { id: string } }>(
    `${NOTIFICATIONS_PATH}/:id/read`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async (request, reply) => {
      const user = await authn.require(request, 'notifications:write')
      const found = await notifications.setRead(user.id, request.params.id, false)
      if (!found) throw new ApiProblem('notificationNotFound')
      return reply.status(204).send()
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${NOTIFICATIONS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async (request, reply) => {
      const user = await authn.require(request, 'notifications:write')
      const found = await notifications.remove(user.id, request.params.id)
      if (!found) throw new ApiProblem('notificationNotFound')
      return reply.status(204).send()
    },
  )

  app.post<{ Body: DeleteNotificationsBody }>(
    NOTIFICATIONS_DELETE_PATH,
    { config: routeAccess.authenticated(), schema: { body: deleteManyBody } },
    async (request, reply) => {
      const user = await authn.require(request, 'notifications:write')
      await notifications.removeMany(user.id, request.body.ids)
      return reply.status(204).send()
    },
  )
}
