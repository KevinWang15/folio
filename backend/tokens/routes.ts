import type { FastifyInstance } from 'fastify'
import { TOKEN_RESOURCES, TOKENS_PATH, type CreateTokenRequest } from '#shared/tokens.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Authentication } from '../auth/authentication.ts'
import { ApiProblem } from '../errors.ts'
import { filled, uuid } from '../schemas.ts'
import type { TokenRepository } from './repository.ts'

const permissionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(
    TOKEN_RESOURCES.map(res => [res, { type: 'string', enum: ['read', 'write'] }]),
  ),
} as const

export function tokenRoutes(
  app: FastifyInstance,
  { tokens, authn, access }: { tokens: TokenRepository; authn: Authentication; access: Access },
) {
  app.get(TOKENS_PATH, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    authorize(await access.reader(caller.user.id), 'token.read')
    return { tokens: await tokens.list(caller.user.id) }
  })

  app.post<{ Body: CreateTokenRequest }>(
    TOKENS_PATH,
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'permissions'],
          properties: {
            name: filled(100),
            permissions: permissionSchema,
            expiresInDays: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1, maximum: 365 }] },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      authorize(await access.reader(caller.user.id), 'token.write')
      const created = await tokens.create(caller.user.id, request.body)
      return reply.status(201).send(created)
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${TOKENS_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const caller = await authn.requireSession(request)
      authorize(await access.reader(caller.user.id), 'token.write')
      const deleted = await tokens.revoke(caller.user.id, request.params.id)
      if (!deleted) throw new ApiProblem('notFound', { detail: 'Token not found.' })
      return reply.status(204).send()
    },
  )
}
