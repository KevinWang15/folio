import { extractMentionsFromText } from 'markora/mentions'
import type { MentionCandidate } from '#shared/documents.ts'
import type { Client } from '../db.ts'
import type { PageTarget } from './documentScope.ts'
import { loadPrincipalsBatch } from './load.ts'
import { can, onDocument } from './policy.ts'
import type { OrgTree } from './tree.ts'

type MentionDocument = Pick<PageTarget, 'id' | 'spaceId' | 'orgNodeId' | 'ownerId'>

/** Suggestions and delivery both require independent access to the discussion. */
export async function mentionRecipients(
  db: Client,
  tree: OrgTree,
  doc: MentionDocument,
  actorId: string | null,
  filter: { query: string } | { handles: readonly string[] },
): Promise<MentionCandidate[]> {
  // Narrow discovery to people with potentially relevant user/group bindings.
  // Only the evaluator below decides access, including reach, exclusions and conditions.
  const lookup = 'query' in filter
  const { rows } = lookup
    ? await db.query<MentionCandidate>(
        `WITH candidates AS (
           SELECT coalesce(b.user_id, gm.user_id) AS id
             FROM bindings b
             LEFT JOIN group_memberships gm ON gm.group_id = b.group_id
             LEFT JOIN documents anchor ON anchor.id = b.document_id
            WHERE b.space_id = $1 OR anchor.space_id = $1
               OR ($2::uuid IS NOT NULL AND b.node_id IS NOT NULL)
         )
         SELECT id, username AS handle, name FROM users
          WHERE id IN (SELECT id FROM candidates)
            AND disabled_at IS NULL AND id IS DISTINCT FROM $3
            AND (strpos(lower(username), lower($4)) > 0 OR strpos(lower(name), lower($4)) > 0)
          ORDER BY lower(username) = lower($4) DESC, strpos(lower(username), lower($4)) = 1 DESC,
                   strpos(lower(name), lower($4)) = 1 DESC, lower(name), username`,
        [doc.spaceId, doc.orgNodeId, actorId, filter.query.trim()],
      )
    : await db.query<MentionCandidate>(
        `SELECT id, username AS handle, name FROM users
          WHERE disabled_at IS NULL AND id IS DISTINCT FROM $1 AND lower(username) = ANY($2::text[])`,
        [actorId, filter.handles],
      )

  const target = onDocument(doc)
  const context = { ownerId: doc.ownerId }
  const matches: MentionCandidate[] = []
  for (let i = 0; i < rows.length; i += 64) {
    // A non-portable account name must never be inserted as someone else's handle.
    const batch = rows.slice(i, i + 64).filter(user => extractMentionsFromText('@' + user.handle)[0] === user.handle)
    const principals = await loadPrincipalsBatch(db, batch.map(u => u.id), { includePublic: false })
    for (const user of batch) {
      const member = principals.get(user.id)!
      if (!can(tree, member, 'doc.read', target, context) || !can(tree, member, 'doc.review', target, context)) continue
      matches.push(user)
      if (lookup && matches.length === 8) return matches
    }
  }
  return matches
}
