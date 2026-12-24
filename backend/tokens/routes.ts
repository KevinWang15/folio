import type { FastifyInstance } from 'fastify'
import {
  TOKEN_RESOURCES,
  TOKENS_PATH,
  type CreateTokenRequest,
  type UpdateTokenRequest,
} from '#shared/tokens.ts'
import type { Database } from '../db.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { filled, optionalText, uuid } from '../schemas.ts'
import type { TokenRepository } from './repository.ts'

const permissionSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: Object.fromEntries(
    TOKEN_RESOURCES.map(res => [res, { type: 'string', enum: ['read', 'write'] }]),
  ),
} as const

export function tokenRoutes(
  app: FastifyInstance,
  { db, tokens, authn, access }: { db: Database; tokens: TokenRepository; authn: Authentication; access: Access },
) {
  app.get(TOKENS_PATH, { config: routeAccess.session({ allowImpersonation: false }) }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    if (caller.impersonator) {
      throw new ApiProblem('forbidden', { detail: 'Cannot inspect personal access tokens while impersonating another user.' })
    }
    authorize(await access.reader(caller.user.id), 'token.read')
    return { tokens: await tokens.list(caller.user.id) }
  })

  app.post<{ Body: CreateTokenRequest }>(
    TOKENS_PATH,
    {
      config: routeAccess.session({ allowImpersonation: false }),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'permissions'],
          properties: {
            name: filled(100),
            description: optionalText(300),
            permissions: permissionSchema,
            expiresInDays: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1, maximum: 365 }] },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot manage personal access tokens while impersonating another user.' })
      }
      const created = await withAccessLock(db, async client => {
        authorize(await loadReader(client, caller.user.id), 'token.write')
        const res = await tokens.create(caller.user.id, request.body, client)
        await writeAudit(client, actorFromRequest(request, caller.user.id), {
          action: 'token.create',
          targetType: 'PersonalAccessToken',
          targetId: res.token.id,
          after: { name: res.token.name, permissions: res.token.permissions, expiresAt: res.token.expiresAt },
        })
        return res
      })
      return reply.status(201).send(created)
    },
  )

  app.patch<{ Params: { id: string }; Body: UpdateTokenRequest }>(
    `${TOKENS_PATH}/:id`,
    {
      config: routeAccess.session({ allowImpersonation: false }),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: filled(100),
            description: optionalText(300),
            permissions: permissionSchema,
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot manage personal access tokens while impersonating another user.' })
      }
      return withAccessLock(db, async client => {
        authorize(await loadReader(client, caller.user.id), 'token.write')
        const updated = await tokens.update(caller.user.id, request.params.id, request.body, client)
        if (!updated) throw new ApiProblem('notFound', { detail: 'Token not found.' })
        await writeAudit(client, actorFromRequest(request, caller.user.id), {
          action: 'token.update',
          targetType: 'PersonalAccessToken',
          targetId: updated.id,
          after: { name: updated.name, permissions: updated.permissions },
        })
        return updated
      })
    },
  )

  app.post<{ Params: { id: string } }>(
    `${TOKENS_PATH}/:id/regenerate`,
    {
      config: routeAccess.session({ allowImpersonation: false }),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot manage personal access tokens while impersonating another user.' })
      }
      return withAccessLock(db, async client => {
        authorize(await loadReader(client, caller.user.id), 'token.write')
        const rotated = await tokens.regenerate(caller.user.id, request.params.id, client)
        if (!rotated) throw new ApiProblem('notFound', { detail: 'Token not found.' })
        await writeAudit(client, actorFromRequest(request, caller.user.id), {
          action: 'token.regenerate',
          targetType: 'PersonalAccessToken',
          targetId: rotated.token.id,
        })
        return rotated
      })
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${TOKENS_PATH}/:id`,
    {
      config: routeAccess.session({ allowImpersonation: false }),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply) => {
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot manage personal access tokens while impersonating another user.' })
      }
      await withAccessLock(db, async client => {
        authorize(await loadReader(client, caller.user.id), 'token.write')
        const deleted = await tokens.revoke(caller.user.id, request.params.id, client)
        if (!deleted) throw new ApiProblem('notFound', { detail: 'Token not found.' })
        await writeAudit(client, actorFromRequest(request, caller.user.id), {
          action: 'token.revoke',
          targetType: 'PersonalAccessToken',
          targetId: request.params.id,
        })
      })
      return reply.status(204).send()
    },
  )
}
