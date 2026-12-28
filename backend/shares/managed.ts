import type { ManagedDocument } from '#shared/drive.ts'
import { bindingQuery, decodeBinding, loadReader, type RawBindingRow } from '../access/load.ts'
import { can, onDocument } from '../access/policy.ts'
import { docSeenParams, docSeenWhere, docVisibilityOf } from '../access/visibility.ts'
import { transaction, type Database } from '../db.ts'

interface Page {
  id: string
  title: string
  spaceId: string
  spaceName: string
  orgNodeId: string | null
  ownerId: string
  ownerName: string
  parentTitle: string | null
  pendingInvitations: number
}

// One snapshot for the management boundary, audience and active links. Fetch
// metadata only, in batches. Never enumerate all users or load document bodies.
export async function managedDocuments(db: Database, userId: string) {
  return transaction(db, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const reader = await loadReader(client, userId)
    const { rows: pages } = await client.query<Page>(
      `SELECT d.id, d.title, d.space_id AS "spaceId", sp.name AS "spaceName",
              sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId", ou.name AS "ownerName",
              parent.title AS "parentTitle",
              (SELECT count(*)::int FROM document_invitations i WHERE i.document_id = d.id
                AND i.closed_at IS NULL AND i.expires_at > now()) AS "pendingInvitations"
         FROM documents d JOIN spaces sp ON sp.id = d.space_id JOIN users ou ON ou.id = d.owner_id
         LEFT JOIN documents parent ON parent.id = d.parent_id AND parent.space_id = d.space_id
              AND parent.trashed_at IS NULL AND ${docSeenWhere(1, 'parent')}
        WHERE d.trashed_at IS NULL AND sp.archived_at IS NULL
          AND ${docSeenWhere(1)} AND ${docSeenWhere(8)} AND ${docSeenWhere(15)}
        ORDER BY d.updated_at DESC, d.id`,
      [...docSeenParams(docVisibilityOf(reader)), ...docSeenParams(docVisibilityOf(reader, 'doc-binding.read')),
        ...docSeenParams(docVisibilityOf(reader, 'doc-binding.write'))],
    )
    if (!pages.length) return []
    const results = new Map<string, ManagedDocument>()
    const bySpace = new Map<string, Page[]>()
    const byId = new Map(pages.map(p => [p.id, p]))
    for (const page of pages) {
      const { id, title, spaceName, parentTitle, ownerName, pendingInvitations } = page
      results.set(id, {
        id, title, spaceName, parentTitle, ownerName, pendingInvitations,
        canShare: can(reader.tree, reader.principal, 'doc.share', onDocument(page), page),
        workspace: false, inherited: false, managedSources: [], published: false, collaborators: [],
        links: 0, protectedLinks: 0, signedInLinks: 0, directLinks: [], directPublications: [], coversSubtree: false,
      })
      if (!bySpace.has(page.spaceId)) bySpace.set(page.spaceId, [])
      bySpace.get(page.spaceId)!.push(page)
    }
    function inherit(result: ManagedDocument, source: string) {
      result.inherited = true
      // Offer a shortcut only when the anchor is itself manageable.
      if (results.has(source) && !result.managedSources.includes(source)) result.managedSources.push(source)
    }
    const spaces = [...bySpace.keys()]
    const grants = await client.query<RawBindingRow & { name: string; username: string | null }>(
      `SELECT grants.*, u.name, u.username FROM (
         ${bindingQuery()}
         WHERE b.space_id = ANY($1::uuid[]) OR d.space_id = ANY($1::uuid[]) OR b.node_id IS NOT NULL
       ) grants LEFT JOIN users u ON u.id = grants."userId"`, [spaces],
    )
    const seen = new Set<string>()
    for (const row of grants.rows) {
      const grant = decodeBinding(row)
      if (!grant || !grant.permissions.some(p => p.capability === 'doc.read')) continue
      // Only report access beyond the owner. For groups, test an ordinary
      // non-owner so owner-conditional permissions never imply group access.
      const subject = { userId: row.userId ?? null, bindings: [grant] }
      const targets = row.documentId ? (row.coveredIds ?? [row.documentId]).map(id => byId.get(id))
        : row.spaceId ? bySpace.get(row.spaceId) : pages
      for (const page of targets ?? []) {
        if (!page || page.ownerId === row.userId || !can(reader.tree, subject, 'doc.read', onDocument(page), page)) continue
        const result = results.get(page.id)!
        const direct = row.documentId === page.id
        if (!row.documentId) result.workspace = true
        else if (!direct) inherit(result, row.documentId)
        if (row.subject === 'anyone') {
          result.published = true
          if (direct) {
            result.directPublications.push(row.id)
            if (row.documentReach === 'subtree') result.coversSubtree = true
          }
        } else if (direct) {
          // Permission to manage a child doesn't disclose ancestor identities.
          const key = [page.id, row.subject, row.userId ?? row.groupId].join('/')
          if (seen.has(key)) continue
          seen.add(key)
          result.collaborators.push({ name: row.groupName ?? row.name, username: row.username })
        }
      }
    }
    const links = await client.query<{ id: string; root: string; page: string; protected: boolean; subtree: boolean; signedIn: boolean }>(
      `SELECT l.id, l.document_id AS root, covered.page, l.password_hash IS NOT NULL AS protected,
              l.document_reach = 'subtree' AS subtree, l.access_scope = 'signed_in' AS "signedIn"
         FROM share_links l JOIN documents d ON d.id = l.document_id
         CROSS JOIN LATERAL unnest(document_scope_ids(l.document_id, l.document_reach, l.excluded_ids)) covered(page)
        WHERE d.space_id = ANY($1::uuid[]) AND d.trashed_at IS NULL
          AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())
          AND covered.page = ANY($2::uuid[])`, [spaces, [...byId.keys()]],
    )
    for (const link of links.rows) {
      const result = results.get(link.page)!
      result.links++
      if (link.protected) result.protectedLinks++
      if (link.signedIn) result.signedInLinks++
      if (link.root !== link.page) inherit(result, link.root)
      else if (result.canShare) {
        result.directLinks.push(link.id)
        if (link.subtree) result.coversSubtree = true
      }
    }
    return [...results.values()]
  })
}
