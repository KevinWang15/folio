import { parsePermissions, type DocumentReach, type OrgReach, type Permission } from '#shared/capabilities.ts'
import type { ShareLinkRole } from '#shared/documents.ts'
import type { Client } from '../db.ts'
import { principalWithShareBinding, type EffectiveBinding, type Place, type Principal } from './policy.ts'
import { OrgTree, type TreeNode } from './tree.ts'

export interface Reader {
  tree: OrgTree
  principal: Principal
}

export interface ShareGrantForPolicy {
  id: string
  documentId: string | null
  spaceId: string | null
  role: ShareLinkRole
  coveredIds?: ReadonlySet<string>
  includeReview?: boolean
}

/** Fail-closed decoder for role permissions stored in JSONB. */
export function storedPermissions(raw: unknown): Permission[] {
  if (!Array.isArray(raw)) return []
  const parsed = parsePermissions(raw)
  return parsed.ok ? parsed.permissions : []
}

export async function loadTree(client: Client): Promise<OrgTree> {
  const { rows } = await client.query<TreeNode>(
    'SELECT id, parent_id AS "parentId", name FROM org_nodes',
  )
  return new OrgTree(rows)
}

interface RawBindingRow {
  id: string
  subject: 'user' | 'group' | 'anyone'
  userId?: string | null
  groupId: string | null
  groupName: string | null
  roleName: string
  permissions: unknown
  nodeId: string | null
  reach: OrgReach | null
  spaceId: string | null
  spaceOrgNodeId: string | null
  documentId: string | null
  docSpaceId: string | null
  docOwnerId: string | null
  documentReach: DocumentReach
  excludedIds: string[]
  coveredIds: string[] | null
  docOrgNodeId: string | null
}

function decodeBinding(row: RawBindingRow): EffectiveBinding | null {
  const permissions = storedPermissions(row.permissions)
  if (permissions.length === 0) return null

  let place: Place
  if (row.documentId !== null) {
    if (!row.docSpaceId) return null
    place = {
      kind: 'document', documentId: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId, anchorOwnerId: row.docOwnerId,
      reach: row.documentReach, excludedIds: row.excludedIds,
      coveredIds: row.documentReach === 'self' ? undefined : new Set(row.coveredIds ?? []),
    }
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
  return {
    id: row.id,
    via,
    roleName: row.roleName,
    permissions,
    place,
  }
}

export async function loadPrincipal(client: Client, userId: string | null): Promise<Principal> {
  const { rows } = await client.query<RawBindingRow>(
    `SELECT b.id, b.subject, b.group_id AS "groupId", g.name AS "groupName",
            r.name AS "roleName", r.permissions,
            b.node_id AS "nodeId", b.reach,
            b.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId",
            b.document_id AS "documentId", b.document_reach AS "documentReach", b.excluded_ids AS "excludedIds",
            CASE WHEN b.document_reach <> 'self' THEN document_scope_ids(b.document_id,b.document_reach,b.excluded_ids) END AS "coveredIds",
            d.space_id AS "docSpaceId", d.owner_id AS "docOwnerId", dsp.org_node_id AS "docOrgNodeId"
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
  )

  const bindings: EffectiveBinding[] = []
  for (const row of rows) {
    const decoded = decodeBinding(row)
    if (decoded) bindings.push(decoded)
  }

  return { userId, bindings }
}

/**
 * Batch-loads principals for many users in 2 constant queries (eliminating N+1 `loadPrincipal` loops).
 */
export async function loadPrincipalsBatch(client: Client, userIds: readonly string[]): Promise<Map<string, Principal>> {
  const result = new Map<string, Principal>()
  if (userIds.length === 0) return result

  const [membershipsRes, bindingsRes] = await Promise.all([
    client.query<{ userId: string; groupId: string }>(
      'SELECT user_id AS "userId", group_id AS "groupId" FROM group_memberships WHERE user_id = ANY($1::uuid[])',
      [userIds],
    ),
    client.query<RawBindingRow>(
      `SELECT b.id, b.subject, b.user_id AS "userId", b.group_id AS "groupId", g.name AS "groupName",
              r.name AS "roleName", r.permissions,
              b.node_id AS "nodeId", b.reach,
              b.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId",
              b.document_id AS "documentId", b.document_reach AS "documentReach", b.excluded_ids AS "excludedIds",
              CASE WHEN b.document_reach <> 'self' THEN document_scope_ids(b.document_id,b.document_reach,b.excluded_ids) END AS "coveredIds",
              d.space_id AS "docSpaceId", d.owner_id AS "docOwnerId", dsp.org_node_id AS "docOrgNodeId"
         FROM bindings b
         JOIN roles r ON r.id = b.role_id
         LEFT JOIN groups g ON g.id = b.group_id
         LEFT JOIN spaces sp ON sp.id = b.space_id
         LEFT JOIN documents d ON d.id = b.document_id
         LEFT JOIN spaces dsp ON dsp.id = d.space_id
        WHERE b.subject = 'anyone'
           OR (b.subject = 'user' AND b.user_id = ANY($1::uuid[]))
           OR (b.subject = 'group' AND b.group_id IN (
             SELECT gm.group_id FROM group_memberships gm WHERE gm.user_id = ANY($1::uuid[])
           ))`,
      [userIds],
    ),
  ])

  const groupsByUser = new Map<string, Set<string>>()
  for (const m of membershipsRes.rows) {
    let set = groupsByUser.get(m.userId)
    if (!set) {
      set = new Set()
      groupsByUser.set(m.userId, set)
    }
    set.add(m.groupId)
  }

  const anyoneBindings: EffectiveBinding[] = []
  const userBindings = new Map<string, EffectiveBinding[]>()
  const groupBindings = new Map<string, EffectiveBinding[]>()

  for (const row of bindingsRes.rows) {
    const decoded = decodeBinding(row)
    if (!decoded) continue
    if (row.subject === 'anyone') {
      anyoneBindings.push(decoded)
    } else if (row.subject === 'user' && row.userId) {
      let arr = userBindings.get(row.userId)
      if (!arr) {
        arr = []
        userBindings.set(row.userId, arr)
      }
      arr.push(decoded)
    } else if (row.subject === 'group' && row.groupId) {
      let arr = groupBindings.get(row.groupId)
      if (!arr) {
        arr = []
        groupBindings.set(row.groupId, arr)
      }
      arr.push(decoded)
    }
  }

  for (const id of userIds) {
    const list: EffectiveBinding[] = [...anyoneBindings, ...(userBindings.get(id) ?? [])]
    const groups = groupsByUser.get(id)
    if (groups) {
      for (const gid of groups) {
        const gb = groupBindings.get(gid)
        if (gb) list.push(...gb)
      }
    }
    result.set(id, { userId: id, bindings: list })
  }

  return result
}

export async function loadReader(client: Client, userId: string | null): Promise<Reader> {
  const [tree, principal] = await Promise.all([loadTree(client), loadPrincipal(client, userId)])
  return { tree, principal }
}

/**
 * Returns a Reader with a verified share link projected into `principal.bindings` as an explicit
 * `EffectiveBinding` on the document or space it targets, so all checks flow through `policy.ts`.
 */
export function withShareGrant(
  reader: Reader,
  share: ShareGrantForPolicy | null | undefined,
  doc: { id: string; spaceId: string; orgNodeId: string | null },
): Reader {
  if (!share) return reader
  if (share.documentId && (share.coveredIds?.has(doc.id) ?? share.documentId === doc.id)) {
    return {
      tree: reader.tree,
      principal: principalWithShareBinding(reader.principal, share, {
        kind: 'document',
        documentId: doc.id,
        spaceId: doc.spaceId,
        orgNodeId: doc.orgNodeId,
      }),
    }
  }
  if (share.spaceId && share.spaceId === doc.spaceId) {
    return {
      tree: reader.tree,
      principal: principalWithShareBinding(reader.principal, share, {
        kind: 'space',
        spaceId: doc.spaceId,
        orgNodeId: doc.orgNodeId,
      }),
    }
  }
  return reader
}
