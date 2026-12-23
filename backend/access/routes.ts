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
import { isCapability, ORG_REACHES, type BindingScope, type Capability } from '#shared/capabilities.ts'
import type { Authentication } from '../auth/authentication.ts'
import { ApiProblem } from '../errors.ts'
import { filled, nullableText, optionalText, uuid } from '../schemas.ts'
import type { AccessService } from './service.ts'

export function accessRoutes(
  app: FastifyInstance,
  { service, authn }: { service: AccessService; authn: Authentication },
) {
  // Organization tree
  app.get(ORG_PATH, async request => {
    const user = await authn.reader(request, 'access:read')
    return service.getOrgTree(user?.id ?? null)
  })

  app.post<{ Body: { parentId: string; name: string } }>(
    `${ORG_PATH}/nodes`,
    {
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
      return reply.status(201).send(await service.createOrgNode(user.id, request.body.parentId, request.body.name))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; parentId?: string } }>(
    `${ORG_PATH}/nodes/:id`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { name: filled(100), parentId: uuid },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateOrgNode(user.id, request.params.id, request.body)
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${ORG_PATH}/nodes/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.deleteOrgNode(user.id, request.params.id)
    },
  )

  // Roles
  app.get(ROLES_PATH, async request => {
    const user = await authn.require(request, 'access:read')
    return { roles: await service.listRoles(user.id) }
  })

  app.post<{ Body: { name: string; description?: string; permissions: unknown[] } }>(
    ROLES_PATH,
    {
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
      return reply.status(201).send(await service.createRole(user.id, request.body))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; description?: string; permissions?: unknown[] } }>(
    `${ROLES_PATH}/:id`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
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
      return service.updateRole(user.id, request.params.id, request.body)
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${ROLES_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteRole(user.id, request.params.id)
      return reply.status(204).send()
    },
  )

  // Groups
  app.get(GROUPS_PATH, async request => {
    const user = await authn.require(request, 'access:read')
    return { groups: await service.listGroups(user.id) }
  })

  app.post<{ Body: { name: string; description?: string } }>(
    GROUPS_PATH,
    {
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
      return reply.status(201).send(await service.createGroup(user.id, request.body))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; description?: string } }>(
    `${GROUPS_PATH}/:id`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { name: filled(80), description: optionalText(300) },
        },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.updateGroup(user.id, request.params.id, request.body)
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${GROUPS_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteGroup(user.id, request.params.id)
      return reply.status(204).send()
    },
  )

  app.put<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/members/:userId`,
    { schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupMember(user.id, request.params.id, request.params.userId, true)
    },
  )

  app.delete<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/members/:userId`,
    { schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupMember(user.id, request.params.id, request.params.userId, false)
    },
  )

  app.put<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/managers/:userId`,
    { schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupManager(user.id, request.params.id, request.params.userId, true)
    },
  )

  app.delete<{ Params: { id: string; userId: string } }>(
    `${GROUPS_PATH}/:id/managers/:userId`,
    { schema: { params: { type: 'object', required: ['id', 'userId'], properties: { id: uuid, userId: uuid } } } },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setGroupManager(user.id, request.params.id, request.params.userId, false)
    },
  )

  // Bindings
  app.get<{ Querystring: { kind?: BindingScope['kind']; targetId?: string; userId?: string; groupId?: string } }>(
    BINDINGS_PATH,
    async request => {
      const user = await authn.require(request, 'access:read')
      return { bindings: await service.listBindings(user.id, request.query) }
    },
  )

  app.post<{ Body: NewBinding }>(
    BINDINGS_PATH,
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['subject', 'roleId', 'scope'],
          properties: {
            subject: {
              type: 'object',
              required: ['type'],
              properties: {
                type: { type: 'string', enum: ['user', 'group', 'anyone'] },
                id: uuid,
              },
            },
            roleId: uuid,
            scope: {
              type: 'object',
              required: ['kind'],
              properties: {
                kind: { type: 'string', enum: ['global', 'organization', 'space', 'document'] },
                nodeId: uuid,
                reach: { type: 'string', enum: [...ORG_REACHES] },
                spaceId: uuid,
                documentId: uuid,
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      return reply.status(201).send(await service.createBinding(user.id, request.body))
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${BINDINGS_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      await service.deleteBinding(user.id, request.params.id)
      return reply.status(204).send()
    },
  )

  // Users
  app.get(USERS_PATH, async request => {
    const user = await authn.require(request, 'access:read')
    return { users: await service.listUsers(user.id) }
  })

  app.post<{ Body: { name: string; username: string; email?: string; password?: string; orgNodeId?: string } }>(
    USERS_PATH,
    {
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
      return reply.status(201).send(await service.createUser(user.id, request.body))
    },
  )

  app.patch<{ Params: { id: string }; Body: { name?: string; email?: string | null; orgNodeId?: string; password?: string } }>(
    `${USERS_PATH}/:id`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: {
          type: 'object',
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
      return service.updateUser(user.id, request.params.id, request.body)
    },
  )

  app.put<{ Params: { id: string }; Body: { admin: boolean } }>(
    `${USERS_PATH}/:id/admin`,
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
        body: { type: 'object', additionalProperties: false, required: ['admin'], properties: { admin: { type: 'boolean' } } },
      },
    },
    async request => {
      const user = await authn.require(request, 'access:write')
      return service.setFullAdmin(user.id, request.params.id, request.body.admin)
    },
  )

  // People & Group lookup (for @mentions, Share modal, Owner pickers)
  app.get<{ Querystring: { q?: string } }>(PEOPLE_PATH, async request => {
    const user = await authn.require(request, 'docs:read')
    return { items: await service.lookupPeople(user.id, request.query.q ?? '') }
  })

  // Access policy explainer
  app.get<{ Querystring: { userId?: string; capability: string; kind?: string; targetId?: string } }>(
    EXPLAIN_PATH,
    async request => {
      const user = await authn.require(request, 'access:read')
      const { userId, capability, kind = 'global', targetId } = request.query
      if (!isCapability(capability)) throw new ApiProblem('invalidInput', { detail: 'Unknown capability.' })
      if (kind !== 'global' && kind !== 'organization' && kind !== 'space' && kind !== 'document') {
        throw new ApiProblem('invalidInput', { detail: 'Invalid target kind.' })
      }
      return service.explainAccess(user.id, {
        userId: userId || null,
        capability: capability as Capability,
        kind,
        targetId,
      })
    },
  )
}
