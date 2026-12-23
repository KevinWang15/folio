import type { FastifyInstance } from 'fastify'
import { SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_PATH, SEARCH_QUERY_MAX, SEARCH_TYPES, type SearchType } from '#shared/search.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import { searchAccessOf } from '../access/visibility.ts'
import type { Authentication } from '../auth/authentication.ts'
import { ApiProblem } from '../errors.ts'
import { uuid } from '../schemas.ts'
import type { FolioSearch } from './index.ts'

export function searchRoutes(
  app: FastifyInstance,
  {
    search,
    authn,
    access,
    reindexAll,
  }: {
    search: FolioSearch
    authn: Authentication
    access: Access
    reindexAll: () => Promise<void>
  },
) {
  app.get<{ Querystring: { q?: string; type?: SearchType; spaceId?: string; limit?: string } }>(
    SEARCH_PATH,
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            q: { type: 'string', maxLength: SEARCH_QUERY_MAX },
            type: { type: 'string', enum: [...SEARCH_TYPES] },
            spaceId: uuid,
            limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
          },
        },
      },
    },
    async request => {
      const caller = await authn.caller(request)
      const reader = await access.reader(caller?.user.id ?? null)
      const tokenPerms = caller?.via === 'token' ? caller.permissions : undefined
      const searchAccess = searchAccessOf(reader, tokenPerms)
      const parsedLimit = request.query.limit ? Math.min(SEARCH_LIMIT_MAX, Math.max(1, Number(request.query.limit))) : SEARCH_LIMIT_DEFAULT
      try {
        return await search.search(request.query.q ?? '', searchAccess, {
          type: request.query.type,
          spaceId: request.query.spaceId,
          limit: parsedLimit,
        })
      } catch (error) {
        request.log.warn(error, 'Search query failed')
        throw new ApiProblem('searchUnavailable')
      }
    },
  )

  app.post(`${SEARCH_PATH}/reindex`, async request => {
    const user = await authn.require(request, 'access:write')
    authorize(await access.reader(user.id), 'search.reindex')
    await reindexAll()
    return { ok: true, semanticEnabled: search.semanticEnabled }
  })
}
