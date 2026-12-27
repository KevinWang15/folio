import type { FastifyInstance } from 'fastify'
import { SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_PATH, SEARCH_QUERY_MAX, SEARCH_TYPES, type SearchHit, type SearchType } from '#shared/search.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Reader } from '../access/load.ts'
import { atOrg, can, onDocument, onSpace } from '../access/policy.ts'
import { searchAccessOf } from '../access/visibility.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import type { Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { uuid } from '../schemas.ts'
import { createFallbackSearch, type FolioSearch } from './index.ts'
import type { IndexSyncStatus } from './sync.ts'

/**
 * Defense-in-depth PostgreSQL hydration of candidate search hits:
 * drops any hit whose underlying row was deleted, trashed, moved, or had RBAC revoked since indexing.
 */
async function hydrateAndVerifyHits(
  db: Database,
  reader: Reader,
  hits: readonly SearchHit[],
  limit: number,
  spaceIdFilter?: string,
): Promise<SearchHit[]> {
  if (hits.length === 0) return []

  const docIds = [...new Set(hits.filter(h => h.kind === 'document' || h.kind === 'comment').map(h => h.documentId ?? h.id))]
  const spaceIds = [...new Set(hits.filter(h => h.kind === 'space').map(h => h.id))]
  const commentIds = [...new Set(hits.filter(h => h.kind === 'comment').map(h => h.id))]

  const [docsRes, spacesRes, commentsRes] = await Promise.all([
    docIds.length > 0
      ? db.query<{ id: string; title: string; spaceId: string; spaceName: string; orgNodeId: string | null; ownerId: string }>(
          `SELECT d.id, d.title, d.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = ANY($1::uuid[]) AND d.trashed_at IS NULL AND sp.archived_at IS NULL`,
          [docIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; title: string; spaceId: string; spaceName: string; orgNodeId: string | null; ownerId: string }> }),
    spaceIds.length > 0
      ? db.query<{ id: string; name: string; orgNodeId: string | null; ownerId: string | null }>(
          `SELECT id, name, org_node_id AS "orgNodeId", owner_id AS "ownerId"
             FROM spaces
            WHERE id = ANY($1::uuid[]) AND archived_at IS NULL`,
          [spaceIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; name: string; orgNodeId: string | null; ownerId: string | null }> }),
    commentIds.length > 0
      ? db.query<{ id: string; documentId: string }>(
          'SELECT id, document_id AS "documentId" FROM document_comments WHERE id = ANY($1::text[])',
          [commentIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; documentId: string }> }),
  ])

  const liveDocs = new Map(docsRes.rows.map(d => [d.id, d]))
  const liveSpaces = new Map(spacesRes.rows.map(s => [s.id, s]))
  const liveComments = new Map(commentsRes.rows.map(c => [c.id, c]))

  const verified: SearchHit[] = []
  for (const hit of hits) {
    if (verified.length >= limit) break
    if (hit.kind === 'document') {
      const live = liveDocs.get(hit.id)
      if (!live) continue
      if (spaceIdFilter && live.spaceId !== spaceIdFilter) continue
      if (!can(reader.tree, reader.principal, 'doc.read', onDocument(live), { ownerId: live.ownerId })) continue
      verified.push({ ...hit, title: live.title, spaceId: live.spaceId, spaceName: live.spaceName })
    } else if (hit.kind === 'comment') {
      const liveComment = liveComments.get(hit.id)
      if (!liveComment) continue
      const liveDoc = liveDocs.get(liveComment.documentId)
      if (!liveDoc) continue
      if (spaceIdFilter && liveDoc.spaceId !== spaceIdFilter) continue
      if (!can(reader.tree, reader.principal, 'doc.read', onDocument(liveDoc), { ownerId: liveDoc.ownerId })) continue
      if (!can(reader.tree, reader.principal, 'doc.review', onDocument(liveDoc), { ownerId: liveDoc.ownerId })) continue
      verified.push({ ...hit, documentId: liveDoc.id, documentTitle: liveDoc.title, spaceId: liveDoc.spaceId, spaceName: liveDoc.spaceName })
    } else if (hit.kind === 'space') {
      const live = liveSpaces.get(hit.id)
      if (!live) continue
      if (!can(reader.tree, reader.principal, 'space.read', onSpace(live), { ownerId: live.ownerId })) continue
      verified.push({ ...hit, title: live.name, spaceName: live.name })
    } else if (hit.kind === 'org') {
      const node = reader.tree.get(hit.id)
      if (!node) continue
      if (!can(reader.tree, reader.principal, 'org.read', atOrg(node.id))) continue
      verified.push({ ...hit, title: node.name, orgPath: reader.tree.pathNames(node.id) })
    }
  }
  return verified
}

export function searchRoutes(
  app: FastifyInstance,
  {
    db,
    search,
    authn,
    access,
    reindexAll,
    syncStatus,
  }: {
    db: Database
    search: FolioSearch
    authn: Authentication
    access: Access
    reindexAll: () => Promise<void>
    syncStatus?: () => IndexSyncStatus
  },
) {
  const fallbackSearch = createFallbackSearch(db)

  app.get<{ Querystring: { q?: string; type?: SearchType; spaceId?: string; limit?: string } }>(
    SEARCH_PATH,
    {
      config: routeAccess.reader(),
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
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.caller(request)
      const reader = await access.reader(caller?.user.id ?? null)
      const tokenPerms = caller?.via === 'token' ? caller.permissions : undefined
      const searchAccess = searchAccessOf(reader, tokenPerms)
      const parsedLimit = request.query.limit ? Math.min(SEARCH_LIMIT_MAX, Math.max(1, Number(request.query.limit))) : SEARCH_LIMIT_DEFAULT
      try {
        const raw = await search.search(request.query.q ?? '', searchAccess, {
          type: request.query.type,
          spaceId: request.query.spaceId,
          limit: parsedLimit,
        })
        const verifiedHits = await hydrateAndVerifyHits(db, reader, raw.hits, parsedLimit, request.query.spaceId)
        return { ...raw, hits: verifiedHits }
      } catch (error) {
        request.log.warn(error, 'Primary search query failed; degrading to database fallback search')
        try {
          const fallback = await fallbackSearch.search(request.query.q ?? '', searchAccess, {
            type: request.query.type,
            spaceId: request.query.spaceId,
            limit: parsedLimit,
          })
          const verifiedHits = await hydrateAndVerifyHits(db, reader, fallback.hits, parsedLimit, request.query.spaceId)
          return { ...fallback, degraded: true, hits: verifiedHits }
        } catch (fallbackErr) {
          request.log.warn(fallbackErr, 'Fallback search query also failed')
          throw new ApiProblem('searchUnavailable')
        }
      }
    },
  )

  app.get(`${SEARCH_PATH}/status`, { config: routeAccess.authenticated() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'access:read')
    authorize(await access.reader(user.id), 'search.reindex')
    return {
      configured: search.configured,
      semanticEnabled: search.semanticEnabled,
      ...(syncStatus ? syncStatus() : {}),
    }
  })

  app.post(`${SEARCH_PATH}/reindex`, { config: routeAccess.authenticated() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'access:write')
    authorize(await access.reader(user.id), 'search.reindex')
    await reindexAll()
    return { ok: true, semanticEnabled: search.semanticEnabled, ...(syncStatus ? syncStatus() : {}) }
  })
}
