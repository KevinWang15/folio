import { DOCUMENT_REACHES, type DocumentScope, type Permission } from '#shared/capabilities.ts'
import type { Client } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from './authorize.ts'
import type { Reader } from './load.ts'
import { can, onDocument } from './policy.ts'

/** What an access check needs to know about a document. */
export interface DocTarget {
  id: string
  spaceId: string
  orgNodeId: string | null
  ownerId: string
}

/** Loads a document's access target. Trashed documents are found only with `includeTrash`. */
export async function loadDocTarget(client: Client, id: string, { includeTrash = false } = {}): Promise<DocTarget | undefined> {
  const { rows: [doc] } = await client.query<DocTarget>(
    `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
       FROM documents d JOIN spaces sp ON sp.id = d.space_id
      WHERE d.id = $1 AND ($2 OR d.trashed_at IS NULL)`,
    [id, includeTrash],
  )
  return doc
}

export interface PageTarget extends DocTarget {
  parentId: string | null
  title: string
  sortOrder: number
}

export async function scopedPages(client: Client, root: string, scope: DocumentScope): Promise<PageTarget[]> {
  const { rows } = await client.query<PageTarget>(
    `SELECT d.id, d.space_id AS "spaceId", s.org_node_id AS "orgNodeId", d.owner_id AS "ownerId",
            d.parent_id AS "parentId", d.title, d.sort_order AS "sortOrder"
       FROM documents d JOIN spaces s ON s.id = d.space_id
      WHERE d.id = ANY(document_scope_ids($1, $2, $3))
        AND d.trashed_at IS NULL ORDER BY d.sort_order, d.id`,
    [root, scope.reach ?? 'self', scope.excludedIds ?? []],
  )
  return rows
}

export function readablePage(reader: Reader, page: PageTarget) {
  return can(reader.tree, reader.principal, 'doc.read', onDocument(page), { ownerId: page.ownerId })
}

// Always check the anchor, even for children-only grants. Call inside `withAccessLock`.
// Traversal is dynamic. New pages inherit, and moves require delegation authority.
export async function checkDocumentGrant(
  client: Client, reader: Reader, root: string, scope: DocumentScope,
  authority: 'doc-binding.write' | 'doc.share', permissions: readonly Permission[],
) {
  const { reach = 'self', excludedIds = [] } = scope
  if (!DOCUMENT_REACHES.includes(reach) || (excludedIds.length && reach === 'self')) {
    throw new ApiProblem('invalidInput', { detail: 'Invalid document reach or exclusions.' })
  }
  const [anchor] = await scopedPages(client, root, {})
  if (!anchor) throw new ApiProblem('documentNotFound')
  authorize(reader, authority, onDocument(anchor), { ownerId: anchor.ownerId })
  if (reach !== 'self') {
    // Exact grants cannot confer rights to unknown future descendants. Only
    // inherited authority or a covering subtree can delegate dynamic reach.
    const inherited: Reader = { ...reader, principal: { ...reader.principal,
      bindings: reader.principal.bindings
        .filter(b => b.place.kind !== 'document' || b.place.reach === 'subtree')
        .map(b => ({ ...b, permissions: b.permissions.filter(p => p.conditions.length === 0) })),
    } }
    const target = onDocument(anchor)
    authorize(inherited, authority, target, { ownerId: anchor.ownerId })
    for (const { capability } of permissions) authorize(inherited, capability, target, { ownerId: anchor.ownerId })
  }
  if (excludedIds.length) {
    const descendants = await scopedPages(client, root, { reach: reach === 'children' ? 'children' : 'descendants' })
    const visible = new Set(descendants.filter(p => readablePage(reader, p)).map(p => p.id))
    if (excludedIds.some(id => !visible.has(id))) {
      throw new ApiProblem('invalidInput', { detail: 'Exclusions must be visible branches under this page.' })
    }
  }
  const pages = reach === 'self' ? [anchor] : await scopedPages(client, root, scope)
  for (const page of pages) {
    const target = onDocument(page)
    const ctx = { ownerId: page.ownerId }
    authorize(reader, authority, target, ctx)
    for (const { capability } of permissions) authorize(reader, capability, target, ctx)
  }
  return pages
}

// Compare effective coverage on the moved branch before and after reparenting,
// inside one transaction. Include links and branch exclusions, even on moves
// where the space does not change. Direct grants move with their page.
export async function inheritedAudience(client: Client, spaceId: string, ids: string[]) {
  const { rows } = await client.query<{ grantId: string; page: string }>(
    `WITH grants AS (
       SELECT id, document_id, document_reach, excluded_ids FROM bindings WHERE document_reach <> 'self'
       UNION ALL
       SELECT id, document_id, document_reach, excluded_ids FROM share_links
        WHERE document_reach <> 'self' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
     )
     SELECT g.id AS "grantId", covered.page
       FROM grants g JOIN documents d ON d.id = g.document_id
       CROSS JOIN LATERAL unnest(document_scope_ids(g.document_id, g.document_reach, g.excluded_ids, true)) covered(page)
      WHERE d.space_id = $1 AND covered.page = ANY($2::uuid[])`, [spaceId, ids],
  )
  return new Set(rows.map(r => r.grantId + '/' + r.page))
}
