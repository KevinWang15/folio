import type { OrgReach, Permission } from '#shared/capabilities.ts'
import type { Client } from '../db.ts'
import type { EffectiveBinding, Place, Principal } from './policy.ts'
import { OrgTree, type TreeNode } from './tree.ts'

export interface Reader {
  tree: OrgTree
  principal: Principal
}

export async function loadTree(client: Client): Promise<OrgTree> {
  const { rows } = await client.query<TreeNode>(
    'SELECT id, parent_id AS "parentId", name FROM org_nodes',
  )
  return new OrgTree(rows)
}

export async function loadReader(client: Client, userId: string | null): Promise<Reader> {
  const [tree, bindingsResult] = await Promise.all([
    loadTree(client),
    client.query<{
      id: string
      subject: 'user' | 'group' | 'anyone'
      groupId: string | null
      groupName: string | null
      roleName: string
      permissions: Permission[]
      nodeId: string | null
      reach: OrgReach | null
      spaceId: string | null
      spaceOrgNodeId: string | null
      documentId: string | null
      docSpaceId: string | null
      docOrgNodeId: string | null
    }>(
      `SELECT b.id, b.subject, b.group_id AS "groupId", g.name AS "groupName",
              r.name AS "roleName", r.permissions,
              b.node_id AS "nodeId", b.reach,
              b.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId",
              b.document_id AS "documentId",
              d.space_id AS "docSpaceId", dsp.org_node_id AS "docOrgNodeId"
         FROM bindings b
         JOIN roles r ON r.id = b.role_id
         LEFT JOIN groups g ON g.id = b.group_id
         LEFT JOIN spaces sp ON sp.id = b.space_id
         LEFT JOIN documents d ON d.id = b.document_id
         LEFT JOIN spaces dsp ON dsp.id = d.space_id
        WHERE b.subject = 'anyone'
           OR ($1::uuid IS NOT NULL AND (
                (b.subject = 'user' AND b.user_id = $1)
                OR (b.subject = 'group' AND b.group_id IN (
                  SELECT gm.group_id FROM group_memberships gm WHERE gm.user_id = $1
                ))
              ))`,
      [userId],
    ),
  ])

  const bindings: EffectiveBinding[] = []
  for (const row of bindingsResult.rows) {
    let place: Place
    if (row.documentId !== null) {
      if (!row.docSpaceId) continue
      place = { kind: 'document', documentId: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
    } else if (row.spaceId !== null) {
      place = { kind: 'space', spaceId: row.spaceId, orgNodeId: row.spaceOrgNodeId }
    } else if (row.nodeId !== null && row.reach !== null) {
      place = { kind: 'organization', nodeId: row.nodeId, reach: row.reach }
    } else {
      place = { kind: 'global' }
    }
    const via: EffectiveBinding['via'] =
      row.subject === 'anyone'
        ? { type: 'anyone' }
        : row.subject === 'group' && row.groupId
          ? { type: 'group', id: row.groupId, name: row.groupName ?? '' }
          : { type: 'user' }
    bindings.push({
      id: row.id,
      via,
      roleName: row.roleName,
      permissions: row.permissions,
      place,
    })
  }

  return { tree, principal: { userId, bindings } }
}
