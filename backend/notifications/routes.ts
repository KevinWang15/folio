import type { FastifyInstance } from 'fastify'
import { NOTIFICATIONS_PATH } from '#shared/notifications.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { uuid } from '../schemas.ts'
import type { NotificationRepository } from './repository.ts'

export function notificationRoutes(
  app: FastifyInstance,
  { notifications, authn }: { notifications: NotificationRepository; authn: Authentication },
) {
  app.get(NOTIFICATIONS_PATH, { config: routeAccess.authenticated() }, async request => {
    const user = await authn.require(request, 'notifications:read')
    return notifications.list(user.id)
  })

  app.post(`${NOTIFICATIONS_PATH}/read-all`, { config: routeAccess.authenticated() }, async (request, reply) => {
    const user = await authn.require(request, 'notifications:write')
    await notifications.markRead(user.id)
    return reply.status(204).send()
  })

  app.post<{ Params: { id: string } }>(
    `${NOTIFICATIONS_PATH}/:id/read`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'notifications:write')
      await notifications.markRead(user.id, request.params.id)
      return reply.status(204).send()
    },
  )
}
