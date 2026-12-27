import type { FastifyInstance } from 'fastify'
import {
  BINDINGS_PATH,
  EXPLAIN_PATH,
  GROUPS_PATH,
  ORG_PATH,
  PEOPLE_PATH,
  ROLES_PATH,
  USERS_PATH,
  type NewBinding,
} from '#shared/access.ts'
import { isCapability, ORG_REACHES, DOCUMENT_REACHES, type BindingScope, type Capability } from '#shared/capabilities.ts'
import { actorFromRequest } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { ApiProblem } from '../errors.ts'
import { filled, nullableText, optionalText, sharingFields, uuid } from '../schemas.ts'
import type { AccessService } from './service.ts'

export function accessRoutes(
  app: FastifyInstance,
  { service, authn }: { service: AccessService; authn: Authentication },
) {
  async function auditActor(request: Parameters<Authentication['caller']>[0], userId: string) {
    const caller = await authn.caller(request)
    const impId = caller?.via === 'session' ? caller.impersonator?.id : undefined
    return actorFromRequest(request, userId, impId)
  }

  // Organization tree
  app.get(ORG_PATH, { config: routeAccess.reader() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.reader(request, 'access:read')
    return service.getOrgTree(user?.id ?? null)
  })

  app.post<{ Body: { parentId: string; name: string } }>(
    `${ORG_PATH}/nodes`,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['parentId', 'name'],
          properties: { parentId: uuid, name: filled(100) },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(
        await service.createOrgNode(user.id, request.body.parentId, request.body.name, await auditActor(request, user.id)),
      )
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; parentId?: string } }>(
    `${ORG_PATH}/nodes/:id`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: { name: filled(100), parentId: uuid },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateOrgNode(user.id, request.params.id, request.body, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${ORG_PATH}/nodes/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.deleteOrgNode(user.id, request.params.id, await auditActor(request, user.id))
    },
  )

  // Roles
  app.get(ROLES_PATH, { config: routeAccess.authenticated() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'access:read')
    return { roles: await service.listRoles(user.id) }
  })

  app.post<{ Body: { name: string; description?: string; permissions: unknown[] } }>(
    ROLES_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'permissions'],
          properties: {
            name: filled(80),
            description: optionalText(300),
            permissions: { type: 'array', minItems: 1, maxItems: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(await service.createRole(user.id, request.body, await auditActor(request, user.id)))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; description?: string; permissions?: unknown[] } }>(
    `${ROLES_PATH}/:id`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: filled(80),
            description: optionalText(300),
            permissions: { type: 'array', minItems: 1, maxItems: 64 },
          },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateRole(user.id, request.params.id, request.body, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${ROLES_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteRole(user.id, request.params.id, await auditActor(request, user.id))
      return reply.status(204).send()
    },
  )

  // Groups
  app.get(GROUPS_PATH, { config: routeAccess.authenticated() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'access:read')
    return { groups: await service.listGroups(user.id) }
  })

  app.post<{ Body: { name: string; description?: string } }>(
    GROUPS_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: { name: filled(80), description: optionalText(300) },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(await service.createGroup(user.id, request.body, await auditActor(request, user.id)))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; description?: string } }>(
    `${GROUPS_PATH}/:id`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: { name: filled(80), description: optionalText(300) },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateGroup(user.id, request.params.id, request.body, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${GROUPS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteGroup(user.id, request.params.id, await auditActor(request, user.id))
      return reply.status(204).send()
    },
  )

  app.put<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/members/:userId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupMember(user.id, request.params.id, request.params.userId, true, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/members/:userId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupMember(user.id, request.params.id, request.params.userId, false, await auditActor(request, user.id))
    },
  )

  app.put<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/managers/:userId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupManager(user.id, request.params.id, request.params.userId, true, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/managers/:userId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupManager(user.id, request.params.id, request.params.userId, false, await auditActor(request, user.id))
    },
  )

  // Bindings
  app.get<{ Querystring: { kind?: BindingScope['kind']; targetId?: string; userId?: string; groupId?: string } }>(
    BINDINGS_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['global', 'organization', 'space', 'document'] },
            targetId: uuid,
            userId: uuid,
            groupId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'access:read')
      return { bindings: await service.listBindings(user.id, request.query) }
    },
  )

  app.post<{ Body: NewBinding }>(
    BINDINGS_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['subject', 'roleId', 'scope'],
          properties: {
            subject: {
              oneOf: [
                { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { const: 'user' }, id: uuid } },
                { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { const: 'group' }, id: uuid } },
                { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { const: 'anyone' } } },
              ],
            },
            roleId: uuid,
            scope: {
              oneOf: [
                { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { const: 'global' } } },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['kind', 'nodeId', 'reach'],
                  properties: { kind: { const: 'organization' }, nodeId: uuid, reach: { type: 'string', enum: [...ORG_REACHES] } },
                },
                { type: 'object', additionalProperties: false, required: ['kind', 'spaceId'], properties: { kind: { const: 'space' }, spaceId: uuid } },
                { type: 'object', additionalProperties: false, required: ['kind', 'documentId'], properties: { kind: { const: 'document' }, documentId: uuid, ...sharingFields, reach: { type: 'string', enum: [...DOCUMENT_REACHES] } } },
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(await service.createBinding(user.id, request.body, await auditActor(request, user.id)))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${BINDINGS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteBinding(user.id, request.params.id, await auditActor(request, user.id))
      return reply.status(204).send()
    },
  )

  // Users
  app.get(USERS_PATH, { config: routeAccess.authenticated() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'access:read')
    return { users: await service.listUsers(user.id) }
  })

  app.post<{ Body: { name: string; username: string; email?: string; password?: string; orgNodeId?: string } }>(
    USERS_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'username'],
          properties: {
            name: filled(120),
            username: filled(120),
            email: optionalText(200),
            password: { type: 'string', minLength: 8, maxLength: 256 },
            orgNodeId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(await service.createUser(user.id, request.body, await auditActor(request, user.id)))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; email?: string | null; orgNodeId?: string; password?: string } }>(
    `${USERS_PATH}/:id`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: filled(120),
            email: nullableText(200),
            orgNodeId: uuid,
            password: { type: 'string', minLength: 8, maxLength: 256 },
          },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateUser(user.id, request.params.id, request.body, await auditActor(request, user.id))
    },
  )

  app.patch<{ Params: { id: string }; Body: { disabled: boolean } }>(
    `${USERS_PATH}/:id/status`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: { type: 'object', additionalProperties: false, required: ['disabled'], properties: { disabled: { type: 'boolean' } } },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setUserDisabled(user.id, request.params.id, request.body.disabled, await auditActor(request, user.id))
    },
  )

  app.post<{ Params: { id: string }; Body: { toUserId: string } }>(
    `${USERS_PATH}/:id/transfer-ownership`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: { type: 'object', additionalProperties: false, required: ['toUserId'], properties: { toUserId: uuid } },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.transferUserOwnership(user.id, request.params.id, request.body.toUserId, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${USERS_PATH}/:id/password`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.removeUserPassword(user.id, request.params.id, await auditActor(request, user.id))
    },
  )

  app.post<{ Params: { id: string } }>(
    `${USERS_PATH}/:id/revoke-sessions`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.revokeUserSessions(user.id, request.params.id, await auditActor(request, user.id))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${USERS_PATH}/:id`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteUser(user.id, request.params.id, await auditActor(request, user.id))
      return reply.status(204).send()
    },
  )

  app.put<{ Params: { id: string }; Body: { admin: boolean } }>(
    `${USERS_PATH}/:id/admin`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: { type: 'object', additionalProperties: false, required: ['admin'], properties: { admin: { type: 'boolean' } } },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setFullAdmin(user.id, request.params.id, request.body.admin, await auditActor(request, user.id))
    },
  )

  // People & Group lookup (for @mentions, Share modal, Group managers, Owner pickers)
  app.get<{ Querystring: { q?: string; excludeGroupId?: string } }>(
    PEOPLE_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            q: { type: 'string', maxLength: 120 },
            excludeGroupId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'access:read')
      return {
        items: await service.lookupPeople(user.id, request.query.q ?? '', {
          excludeGroupId: request.query.excludeGroupId,
        }),
      }
    },
  )

  // Access policy explainer
  app.get<{ Querystring: { userId?: string; capability: string; kind?: string; targetId?: string } }>(
    EXPLAIN_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          required: ['capability'],
          properties: {
            userId: { anyOf: [uuid, { const: '' }] },
            capability: { type: 'string', minLength: 1, maxLength: 64 },
            kind: { type: 'string', enum: ['global', 'organization', 'space', 'document'] },
            targetId: uuid,
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'access:read')
      const { userId, capability, kind = 'global', targetId } = request.query
      if (!isCapability(capability)) throw new ApiProblem('invalidInput', { detail: 'Unknown capability.' })
      return service.explainAccess(user.id, {
        userId: userId || null,
        capability: capability as Capability,
        kind: kind as BindingScope['kind'],
        targetId,
      })
    },
  )
}
