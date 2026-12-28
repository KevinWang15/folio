import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  PUSH_CONFIG_PATH,
  PUSH_LATEST_PATH,
  PUSH_LIMITS,
  PUSH_SUBSCRIPTION_PATH,
  PUSH_TEST_PATH,
  type DeletePushSubscriptionBody,
  type PushConfigResponse,
  type PushLatestResponse,
  type SendPushTestBody,
  type SendPushTestResponse,
  type UpsertPushSubscriptionBody,
  type UpsertPushSubscriptionResponse,
} from '#shared/push.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { formatEmptyPushFallback, formatNotificationForPush, formatTestPush } from './format.ts'
import type { WebPushService } from './push.ts'
import type { NotificationRepository } from './repository.ts'

const upsertBody = {
  type: 'object',
  additionalProperties: false,
  required: ['endpoint'],
  properties: {
    endpoint: { type: 'string', minLength: 1, maxLength: PUSH_LIMITS.endpoint },
  },
} as const

const deleteBody = {
  type: 'object',
  additionalProperties: false,
  required: ['endpoint'],
  properties: {
    endpoint: { type: 'string', minLength: 1, maxLength: PUSH_LIMITS.endpoint },
  },
} as const

const testBody = {
  type: 'object',
  additionalProperties: false,
  required: ['endpoint'],
  properties: {
    endpoint: { type: 'string', minLength: 1, maxLength: PUSH_LIMITS.endpoint },
    delaySeconds: { type: 'integer', minimum: 0, maximum: PUSH_LIMITS.testDelayMaxSeconds },
  },
} as const

const latestQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    endpoint: { type: 'string', maxLength: PUSH_LIMITS.endpoint },
  },
} as const

/**
 * Browser Web Push routes (`shared/push.ts`): requires an authenticated user with `notification.read`
 * (and `notifications:read` / `notifications:write` PAT scopes when called with a token).
 */
export function pushRoutes(
  app: FastifyInstance,
  {
    webPush,
    notifications,
    access,
    authn,
  }: {
    webPush?: WebPushService
    notifications: NotificationRepository
    access: Access
    authn: Authentication
  },
) {
  const requireNotificationReader = async (
    request: FastifyRequest,
    permission: 'notifications:read' | 'notifications:write',
  ) => {
    const user = await authn.require(request, permission)
    const reader = await access.reader(user.id)
    authorize(reader, 'notification.read')
    return user
  }

  app.get(
    PUSH_CONFIG_PATH,
    { config: routeAccess.authenticated() },
    async (request, reply): Promise<PushConfigResponse> => {
      await requireNotificationReader(request, 'notifications:read')
      reply.header('Cache-Control', 'no-store')
      return webPush
        ? { enabled: true, vapidPublicKey: webPush.vapidPublicKey }
        : { enabled: false, vapidPublicKey: null }
    },
  )

  app.put<{ Body: UpsertPushSubscriptionBody }>(
    PUSH_SUBSCRIPTION_PATH,
    { config: routeAccess.authenticated(), schema: { body: upsertBody } },
    async (request, reply): Promise<UpsertPushSubscriptionResponse> => {
      const user = await requireNotificationReader(request, 'notifications:write')
      if (!webPush) throw new ApiProblem('pushDisabled')
      const userAgent = typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : ''
      const { pushService } = await webPush.upsertSubscription({
        userId: user.id,
        endpoint: request.body.endpoint,
        userAgent,
      })
      reply.header('Cache-Control', 'no-store')
      return { subscribed: true, pushService }
    },
  )

  app.delete<{ Body: DeletePushSubscriptionBody }>(
    PUSH_SUBSCRIPTION_PATH,
    { config: routeAccess.authenticated(), schema: { body: deleteBody } },
    async (request, reply) => {
      const user = await requireNotificationReader(request, 'notifications:write')
      if (webPush) await webPush.removeSubscription(user.id, request.body.endpoint)
      return reply.status(204).send()
    },
  )

  app.post<{ Body: SendPushTestBody }>(
    PUSH_TEST_PATH,
    { config: routeAccess.authenticated(), schema: { body: testBody } },
    async (request, reply): Promise<SendPushTestResponse> => {
      const user = await requireNotificationReader(request, 'notifications:write')
      if (!webPush) throw new ApiProblem('pushDisabled')
      reply.header('Cache-Control', 'no-store')
      return webPush.sendTest({
        userId: user.id,
        endpoint: request.body.endpoint,
        delaySeconds: request.body.delaySeconds ?? 0,
      })
    },
  )

  app.get<{ Querystring: { endpoint?: string } }>(
    PUSH_LATEST_PATH,
    { config: routeAccess.authenticated(), schema: { querystring: latestQuery } },
    async (request, reply): Promise<PushLatestResponse> => {
      const user = await requireNotificationReader(request, 'notifications:read')
      reply.header('Cache-Control', 'no-store')

      if (webPush?.consumePendingTest(user.id, request.query.endpoint)) {
        return { kind: 'test', ...formatTestPush(), unreadCount: 0 }
      }

      const inbox = await notifications.list(user.id, { unreadOnly: true, limit: 1 })
      const newest = inbox.notifications[0]
      if (!newest) {
        return { kind: 'empty', ...formatEmptyPushFallback(), unreadCount: inbox.unreadCount }
      }

      return {
        kind: 'notification',
        ...formatNotificationForPush(newest),
        unreadCount: inbox.unreadCount,
      }
    },
  )
}
