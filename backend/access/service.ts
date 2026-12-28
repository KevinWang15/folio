import type {
  BindingView,
  ExplainResponse,
  GroupMemberView,
  GroupView,
  ManagedUserView,
  NewBinding,
  OrgTreeView,
  PersonLookupItem,
  RoleView,
} from '#shared/access.ts'
import {
  ORG_REACHES,
  parsePermissions,
  roleScope,
  scopeOf,
  type BindingScope,
  type Capability,
  type CapabilityScope,
  type DocumentReach,
  type OrgReach,
} from '#shared/capabilities.ts'
import { attachmentUrl } from '#shared/attachments.ts'
import { SYSTEM_ACTOR, writeAudit, type AuditActor } from '../audit.ts'
import type { Client, Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { Accounts } from '../auth/accounts.ts'
import { checkDocumentGrant } from './documentScope.ts'
import { authorize } from './authorize.ts'
import { loadPrincipal, loadPrincipalsBatch, loadReader, loadTree, storedPermissions, type Reader } from './load.ts'
import { withAccessLock as runWithAccessLock } from './lock.ts'
import {
  atOrg,
  bindingAuthorityProblem,
  bindingCapability,
  bindingScope,
  bindingShapeProblem,
  can,
  explainBindings,
  GLOBAL,
  grantedOrgNodes,
  isFullAdministrator,
  isPrivilegedAccount,
  onDocument,
  onSpace,
  type Place,
  type ResourceContext,
  type Target,
} from './policy.ts'
import { ADMINISTRATOR, BINDING_COLUMNS, bindingValues, bindSystemRole } from './roles.ts'

export interface AccessHooks {
  onOrgChanged?: (event?: { deletedIds?: string[]; cascade?: boolean }) => void
  onBindingRemoved?: (bindingId: string) => void
  onAccessChanged?: (userId?: string) => void
  onDocsChanged?: (docIds: string[]) => void
  onDocumentShared?: (event: {
    actorId: string
    actorName: string
    documentId: string
    subject: { type: 'user'; id: string } | { type: 'group'; id: string }
    roleName: string
  }) => void
  deleteAttachmentObject?: (storageKey: string) => Promise<void>
}

function storedRoleScope(permissions: ReturnType<typeof storedPermissions>): CapabilityScope {
  const scope = roleScope(permissions)
  if (!scope) throw new ApiProblem('internal', { detail: 'Invalid stored role permissions.' })
  return scope
}

export interface AccessService {
  getOrgTree(actorId: string | null): Promise<OrgTreeView>
  createOrgNode(actorId: string, parentId: string, name: string, auditActor?: AuditActor): Promise<OrgTreeView>
  updateOrgNode(actorId: string, id: string, patch: { name?: string; parentId?: string }, auditActor?: AuditActor): Promise<OrgTreeView>
  deleteOrgNode(actorId: string, id: string, auditActor?: AuditActor): Promise<OrgTreeView>

  listRoles(actorId: string): Promise<RoleView[]>
  createRole(actorId: string, input: { name: string; description?: string; permissions: unknown[] }, auditActor?: AuditActor): Promise<RoleView>
  updateRole(actorId: string, id: string, input: { name?: string; description?: string; permissions?: unknown[] }, auditActor?: AuditActor): Promise<RoleView>
  deleteRole(actorId: string, id: string, auditActor?: AuditActor): Promise<void>

  listGroups(actorId: string): Promise<GroupView[]>
  createGroup(actorId: string, input: { name: string; description?: string }, auditActor?: AuditActor): Promise<GroupView>
  updateGroup(actorId: string, id: string, input: { name?: string; description?: string }, auditActor?: AuditActor): Promise<GroupView>
  deleteGroup(actorId: string, id: string, auditActor?: AuditActor): Promise<void>
  setGroupMember(actorId: string, groupId: string, userId: string, present: boolean, auditActor?: AuditActor): Promise<GroupView>
  setGroupManager(actorId: string, groupId: string, userId: string, present: boolean, auditActor?: AuditActor): Promise<GroupView>

  listBindings(actorId: string, filter?: { kind?: BindingScope['kind']; targetId?: string; userId?: string; groupId?: string }): Promise<BindingView[]>
  createBinding(actorId: string, input: NewBinding, auditActor?: AuditActor): Promise<BindingView>
  deleteBinding(actorId: string, bindingId: string, auditActor?: AuditActor): Promise<void>

  listUsers(actorId: string): Promise<ManagedUserView[]>
  createUser(actorId: string, input: { name: string; username: string; email?: string; password?: string; orgNodeId?: string }, auditActor?: AuditActor): Promise<ManagedUserView>
  updateUser(actorId: string, userId: string, patch: { name?: string; email?: string | null; orgNodeId?: string; password?: string }, auditActor?: AuditActor): Promise<ManagedUserView>
  setUserDisabled(actorId: string, userId: string, disabled: boolean, auditActor?: AuditActor): Promise<ManagedUserView>
  transferUserOwnership(actorId: string, fromUserId: string, toUserId: string, auditActor?: AuditActor): Promise<{ transferredDocuments: number; transferredSpaces: number }>
  removeUserPassword(actorId: string, userId: string, auditActor?: AuditActor): Promise<ManagedUserView>
  revokeUserSessions(actorId: string, userId: string, auditActor?: AuditActor): Promise<{ revoked: number }>
  deleteUser(actorId: string, userId: string, auditActor?: AuditActor): Promise<void>
  setFullAdmin(actorId: string, userId: string, admin: boolean, auditActor?: AuditActor): Promise<ManagedUserView>

  lookupPeople(actorId: string, query: string, options?: { excludeGroupId?: string }): Promise<PersonLookupItem[]>
  explainAccess(actorId: string, params: { userId: string | null; capability: Capability; kind: Target['kind']; targetId?: string }): Promise<ExplainResponse>
}

function escapeLike(raw: string): string {
  return raw.replace(/[%_\\]/g, '\\$&')
}

function isFkOrRestrictViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code
  return code === '23503' || code === '23001'
}

export function createAccessService(db: Database, accounts: Accounts, hooks: AccessHooks = {}): AccessService {
  const actorOf = (actorId: string, auditActor?: AuditActor): AuditActor =>
    auditActor ?? { type: 'user', userId: actorId }
  const withAccessLock = <T>(
    _db: Database,
    work: (client: Client) => Promise<T>,
    auditActor?: AuditActor,
  ): Promise<T> => runWithAccessLock(db, work, { impersonatorUserId: auditActor?.impersonatorUserId })

  function assertAdminAuthority(reader: Reader): void {
    authorize(reader, 'global-binding.write')
    const rootPlace: Place = { kind: 'organization', nodeId: reader.tree.root.id, reach: 'descendants' }
    const problem = bindingAuthorityProblem(reader.tree, reader.principal, rootPlace)
    if (problem) throw new ApiProblem('missingCapability', { detail: problem })
  }

  async function loadOrgView(client: Client, reader: Reader): Promise<OrgTreeView> {
    const allowed = grantedOrgNodes(reader.tree, reader.principal, 'org.read')
    const writable = grantedOrgNodes(reader.tree, reader.principal, 'org.write')
    const [memberCounts, spaceCounts] = await Promise.all([
      client.query<{ orgNodeId: string; count: string }>('SELECT org_node_id AS "orgNodeId", count(*)::text FROM users GROUP BY org_node_id'),
      client.query<{ orgNodeId: string; count: string }>('SELECT org_node_id AS "orgNodeId", count(*)::text FROM spaces WHERE org_node_id IS NOT NULL GROUP BY org_node_id'),
    ])
    const membersByOrg = new Map(memberCounts.rows.map(r => [r.orgNodeId, Number(r.count)]))
    const spacesByOrg = new Map(spaceCounts.rows.map(r => [r.orgNodeId, Number(r.count)]))

    const visible = new Set<string>()
    for (const id of allowed) {
      for (const ancestor of reader.tree.path(id)) visible.add(ancestor.id)
    }

    const nodes = reader.tree
      .all()
      .filter(n => visible.has(n.id))
      .map(n => {
        const readable = allowed.has(n.id)
        return {
          id: n.id,
          parentId: n.parentId,
          name: n.name,
          path: reader.tree.pathNames(n.id),
          readable,
          writable: writable.has(n.id),
          memberCount: readable ? (membersByOrg.get(n.id) ?? 0) : 0,
          spaceCount: readable ? (spacesByOrg.get(n.id) ?? 0) : 0,
        }
      })
    return { rootId: reader.tree.root.id, nodes }
  }

  async function resolvePlace(client: Client, scope: BindingScope): Promise<{ place: Place; resource?: ResourceContext }> {
    switch (scope.kind) {
      case 'global':
        return { place: { kind: 'global' } }
      case 'organization': {
        if (!ORG_REACHES.includes(scope.reach)) throw new ApiProblem('invalidInput', { detail: 'Invalid organization reach.' })
        const { rows: [org] } = await client.query<{ id: string }>('SELECT id FROM org_nodes WHERE id = $1', [scope.nodeId])
        if (!org) throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        return { place: { kind: 'organization', nodeId: org.id, reach: scope.reach } }
      }
      case 'space': {
        const { rows: [sp] } = await client.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1',
          [scope.spaceId],
        )
        if (!sp) throw new ApiProblem('spaceNotFound')
        return { place: { kind: 'space', spaceId: sp.id, orgNodeId: sp.orgNodeId }, resource: { ownerId: sp.ownerId } }
      }
      case 'document': {
        const { rows: [doc] } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1`,
          [scope.documentId],
        )
        if (!doc) throw new ApiProblem('documentNotFound')
        return {
          place: { kind: 'document', documentId: doc.id, spaceId: doc.spaceId, orgNodeId: doc.orgNodeId },
          resource: { ownerId: doc.ownerId },
        }
      }
    }
  }

  interface BindingRow {
    id: string
    subject: 'user' | 'group' | 'anyone'
    userId: string | null
    userName: string | null
    userUsername: string | null
    groupId: string | null
    groupName: string | null
    roleId: string
    roleName: string
    permissions: unknown
    nodeId: string | null
    reach: OrgReach | null
    spaceId: string | null
    spaceName: string | null
    spaceOrgNodeId: string | null
    spaceOwnerId: string | null
    documentId: string | null
    documentReach: DocumentReach
    excludedIds: string[]
    documentTitle: string | null
    docSpaceId: string | null
    docOrgNodeId: string | null
    docOwnerId: string | null
    createdAt: Date
  }

  async function fetchBindings(
    client: Client,
    reader: Reader,
    whereSql: string,
    params: unknown[],
    options: {
      isInherited?: (row: BindingRow) => boolean
      forceNonRemovable?: (row: BindingRow) => boolean
      skipReadFilter?: boolean
      filterRoleScope?: CapabilityScope
    } = {},
  ): Promise<BindingView[]> {
    const { rows } = await client.query<BindingRow>(
      `SELECT b.id, b.subject,
              b.user_id AS "userId", u.name AS "userName", u.username AS "userUsername",
              b.group_id AS "groupId", g.name AS "groupName",
              r.id AS "roleId", r.name AS "roleName", r.permissions,
              b.node_id AS "nodeId", b.reach,
              b.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId",
              b.document_id AS "documentId", b.document_reach AS "documentReach", b.excluded_ids AS "excludedIds", d.title AS "documentTitle", d.space_id AS "docSpaceId", dsp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId",
              b.created_at AS "createdAt"
         FROM bindings b
         JOIN roles r ON r.id = b.role_id
         LEFT JOIN users u ON u.id = b.user_id
         LEFT JOIN groups g ON g.id = b.group_id
         LEFT JOIN spaces sp ON sp.id = b.space_id
         LEFT JOIN documents d ON d.id = b.document_id
         LEFT JOIN spaces dsp ON dsp.id = d.space_id
        ${whereSql}
        ORDER BY b.created_at DESC`,
      params,
    )

    const views: BindingView[] = []
    for (const row of rows) {
      const permissions = storedPermissions(row.permissions)
      const scopeOfRole = roleScope(permissions)
      if (!scopeOfRole) continue
      if (options.filterRoleScope && scopeOfRole !== options.filterRoleScope) continue

      let target: Target
      let place: Place
      let scope: BindingScope
      let scopeLabel: string
      let resource: ResourceContext | undefined
      if (row.documentId !== null && row.docSpaceId) {
        target = onDocument({ id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId })
        place = { kind: 'document', documentId: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
        scope = { kind: 'document', documentId: row.documentId, reach: row.documentReach, excludedIds: row.excludedIds }
        scopeLabel = row.documentTitle ?? row.documentId
        resource = { ownerId: row.docOwnerId }
      } else if (row.spaceId !== null) {
        target = onSpace({ id: row.spaceId, orgNodeId: row.spaceOrgNodeId })
        place = { kind: 'space', spaceId: row.spaceId, orgNodeId: row.spaceOrgNodeId }
        scope = { kind: 'space', spaceId: row.spaceId }
        scopeLabel = row.spaceName ?? row.spaceId
        resource = { ownerId: row.spaceOwnerId }
      } else if (row.nodeId !== null && row.reach !== null) {
        target = atOrg(row.nodeId)
        place = { kind: 'organization', nodeId: row.nodeId, reach: row.reach }
        scope = { kind: 'organization', nodeId: row.nodeId, reach: row.reach }
        scopeLabel = `${reader.tree.pathNames(row.nodeId).join(' / ')} (${row.reach})`
      } else {
        target = GLOBAL
        place = { kind: 'global' }
        scope = { kind: 'global' }
        scopeLabel = 'Global'
      }

      if (!options.skipReadFilter) {
        const [readCap] = bindingCapability(target, 'read')
        if (!can(reader.tree, reader.principal, readCap, target, resource)) continue
      }

      const subject: BindingView['subject'] =
        row.subject === 'anyone'
          ? { type: 'anyone' }
          : row.subject === 'group' && row.groupId
            ? { type: 'group', id: row.groupId, name: row.groupName ?? '' }
            : { type: 'user', id: row.userId ?? '', name: row.userName ?? '', username: row.userUsername ?? '' }

      const inherited = options.isInherited?.(row) ?? false
      const removable = !(options.forceNonRemovable?.(row) ?? false)
        && bindingAuthorityProblem(reader.tree, reader.principal, place, resource) === undefined

      views.push({
        id: row.id,
        subject,
        role: { id: row.roleId, name: row.roleName, scope: scopeOfRole },
        scope,
        scopeLabel,
        publication: row.subject === 'anyone' && scope.kind === 'document'
          && (scope.reach === 'self' || scope.reach === 'subtree')
          && permissions.some(p => p.capability === 'doc.read' && p.conditions.length === 0),
        inherited,
        removable,
        createdAt: row.createdAt.toISOString(),
      })
    }
    return views
  }

  async function fetchGroupsBatch(client: Client, reader: Reader, singleId?: string): Promise<GroupView[]> {
    const { rows } = await client.query<{
      id: string
      name: string
      description: string
      avatarId: string | null
      managerIds: string[]
      members: Array<{ id: string; name: string; username: string; avatarId: string | null }>
    }>(
      `SELECT g.id, g.name, g.description, g.avatar_id AS "avatarId",
              COALESCE(
                (SELECT json_agg(gm2.user_id) FROM group_managers gm2 WHERE gm2.group_id = g.id),
                '[]'::json
              ) AS "managerIds",
              COALESCE(
                (SELECT json_agg(
                   json_build_object('id', u.id, 'name', u.name, 'username', u.username, 'avatarId', u.avatar_id)
                   ORDER BY u.name ASC
                 )
                   FROM group_memberships gm
                   JOIN users u ON u.id = gm.user_id
                  WHERE gm.group_id = g.id),
                '[]'::json
              ) AS members
         FROM groups g
        ${singleId ? 'WHERE g.id = $1' : ''}
        ORDER BY g.name ASC`,
      singleId ? [singleId] : [],
    )
    return rows.map(row => {
      const managerSet = new Set(row.managerIds)
      const members: GroupMemberView[] = row.members.map(m => ({
        id: m.id,
        name: m.name,
        username: m.username,
        ...(m.avatarId && { avatar: attachmentUrl(m.avatarId) }),
        isManager: managerSet.has(m.id),
      }))
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        ...(row.avatarId && { avatar: attachmentUrl(row.avatarId) }),
        canManage: can(reader.tree, reader.principal, 'group.write', GLOBAL, { managerIds: row.managerIds }),
        memberCount: members.length,
        managerIds: [...managerSet],
        members,
      }
    })
  }

  async function fetchGroup(client: Client, reader: Reader, groupId: string): Promise<GroupView> {
    const [g] = await fetchGroupsBatch(client, reader, groupId)
    if (!g) throw new ApiProblem('notFound', { detail: 'Group not found.' })
    return g
  }

  async function fetchUsers(client: Client, singleId?: string): Promise<ManagedUserView[]> {
    const tree = await loadTree(client)
    const { rows } = await client.query<{
      id: string
      name: string
      username: string
      email: string | null
      givenName: string | null
      avatarId: string | null
      orgNodeId: string
      hasPassword: boolean
      hasOidc: boolean
      disabledAt: Date | null
      ownedDocCount: string
      activeSessions: string
      createdAt: Date
      lastSignedInAt: Date | null
      lastActiveAt: Date | null
    }>(
      `SELECT u.id, u.name, u.username, u.email, u.given_name AS "givenName",
              u.avatar_id AS "avatarId", u.org_node_id AS "orgNodeId",
              EXISTS (SELECT 1 FROM user_passwords up WHERE up.user_id = u.id) AS "hasPassword",
              EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS "hasOidc",
              u.disabled_at AS "disabledAt",
              (SELECT count(*)::text FROM documents d WHERE d.owner_id = u.id) AS "ownedDocCount",
              (SELECT count(*)::text FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now() AND s.absolute_expires_at > now()) AS "activeSessions",
              u.created_at AS "createdAt",
              u.last_signed_in_at AS "lastSignedInAt",
              u.last_active_at AS "lastActiveAt"
         FROM users u
        ${singleId ? 'WHERE u.id = $1' : ''}
        ORDER BY u.name ASC`,
      singleId ? [singleId] : [],
    )
    const principals = await loadPrincipalsBatch(client, rows.map(r => r.id))
    return rows.map(r => ({
      id: r.id,
      name: r.name,
      username: r.username,
      email: r.email,
      givenName: r.givenName,
      ...(r.avatarId && { avatar: attachmentUrl(r.avatarId) }),
      orgNodeId: r.orgNodeId,
      orgPath: tree.pathNames(r.orgNodeId),
      hasPassword: r.hasPassword,
      hasOidc: r.hasOidc,
      isFullAdmin: isFullAdministrator(tree, principals.get(r.id) ?? { userId: r.id, bindings: [] }),
      disabledAt: r.disabledAt?.toISOString() ?? null,
      ownedDocCount: Number(r.ownedDocCount),
      activeSessions: Number(r.activeSessions),
      createdAt: r.createdAt.toISOString(),
      lastSignedInAt: r.lastSignedInAt?.toISOString() ?? null,
      lastActiveAt: r.lastActiveAt?.toISOString() ?? null,
    }))
  }

  return {
    async getOrgTree(actorId) {
      const reader = await loadReader(db, actorId)
      return loadOrgView(db, reader)
    },

    async createOrgNode(actorId, parentId, name, auditActor) {
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        if (!reader.tree.has(parentId)) throw new ApiProblem('notFound', { detail: 'Parent organization not found.' })
        authorize(reader, 'org.write', atOrg(parentId))
        try {
          const { rows: [inserted] } = await client.query<{ id: string }>(
            'INSERT INTO org_nodes (parent_id, name) VALUES ($1, $2) RETURNING id',
            [parentId, name.trim()],
          )
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'org.create',
            targetType: 'OrgNode',
            targetId: inserted.id,
            after: { parentId, name: name.trim() },
          })
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('duplicateName', { detail: 'An organization with that name already exists under this parent.' })
          }
          throw err
        }
        return loadOrgView(client, await loadReader(client, actorId))
      }, auditActor)
      hooks.onOrgChanged?.({ cascade: false })
      return result
    },

    async updateOrgNode(actorId, id, patch, auditActor) {
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const node = reader.tree.get(id)
        if (!node) throw new ApiProblem('notFound', { detail: 'Organization not found.' })
        authorize(reader, 'org.write', atOrg(node.parentId ?? id))
        const before = { name: node.name, parentId: node.parentId }
        if (patch.parentId !== undefined && patch.parentId !== node.parentId) {
          if (node.parentId === null) throw new ApiProblem('invalidInput', { detail: 'Cannot move the root organization.' })
          if (!reader.tree.has(patch.parentId)) throw new ApiProblem('notFound', { detail: 'Target parent organization not found.' })
          if (reader.tree.isAncestorOrSelf(id, patch.parentId)) throw new ApiProblem('cycleDetected')
          authorize(reader, 'org.write', atOrg(patch.parentId))
          const oldAncestors = new Set(reader.tree.path(node.parentId).map(n => n.id))
          const newAncestors = reader.tree.path(patch.parentId).map(n => n.id).filter(ancId => !oldAncestors.has(ancId))
          const movedSubtree = reader.tree.subtree(node.id)
          if (newAncestors.length > 0) {
            const { rows: [impact] } = await client.query<{ hasAncestors: boolean; hasDescendants: boolean }>(
              `SELECT
                 EXISTS (SELECT 1 FROM bindings WHERE node_id = ANY($1::uuid[]) AND reach = 'ancestors') AS "hasAncestors",
                 EXISTS (SELECT 1 FROM bindings WHERE node_id = ANY($2::uuid[]) AND reach = 'descendants') AS "hasDescendants"`,
              [movedSubtree, newAncestors],
            )
            if (impact.hasAncestors && !newAncestors.every(ancId => can(reader.tree, reader.principal, 'org-binding.write', atOrg(ancId)))) {
              throw new ApiProblem('missingCapability', { detail: 'Moving an org with ancestors bindings requires org-binding.write on the destination path.' })
            }
            if (impact.hasDescendants && !movedSubtree.every(subId => can(reader.tree, reader.principal, 'org-binding.write', atOrg(subId)))) {
              throw new ApiProblem('missingCapability', { detail: 'Moving an org under a branch with descendants bindings requires org-binding.write on the moved orgs.' })
            }
          }
        }
        if (patch.parentId !== undefined || patch.name !== undefined) {
          try {
            await client.query(
              `UPDATE org_nodes
                  SET parent_id = COALESCE($2, parent_id),
                      name = COALESCE($3, name)
                WHERE id = $1`,
              [id, patch.parentId ?? null, patch.name !== undefined ? patch.name.trim() : null],
            )
          } catch (err: unknown) {
            if ((err as { code?: string })?.code === '23505') throw new ApiProblem('duplicateName')
            throw err
          }
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'org.update',
          targetType: 'OrgNode',
          targetId: id,
          before,
          after: { name: patch.name?.trim() ?? node.name, parentId: patch.parentId ?? node.parentId },
        })
        return loadOrgView(client, await loadReader(client, actorId))
      }, auditActor)
      hooks.onOrgChanged?.({ cascade: true })
      return result
    },

    async deleteOrgNode(actorId, id, auditActor) {
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const node = reader.tree.get(id)
        if (!node) throw new ApiProblem('notFound', { detail: 'Organization not found.' })
        if (node.parentId === null) throw new ApiProblem('invalidInput', { detail: 'Cannot delete the root organization.' })
        authorize(reader, 'org.write', atOrg(node.parentId))
        if (reader.tree.childrenOf(id).length > 0) {
          throw new ApiProblem('conflict', { detail: 'Cannot delete an organization that has child organizations.' })
        }
        try {
          await client.query('DELETE FROM org_nodes WHERE id = $1', [id])
        } catch (err: unknown) {
          if (isFkOrRestrictViolation(err)) {
            throw new ApiProblem('conflict', { detail: 'Organization still has members, spaces, or role bindings.' })
          }
          throw err
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'org.delete',
          targetType: 'OrgNode',
          targetId: id,
          before: { name: node.name, parentId: node.parentId },
        })
        return loadOrgView(client, await loadReader(client, actorId))
      }, auditActor)
      hooks.onOrgChanged?.({ deletedIds: [id] })
      return result
    },

    async listRoles(actorId) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'role.read')
      const { rows } = await db.query<{
        id: string
        name: string
        description: string
        system: boolean
        permissions: unknown
        bindingCount: string
      }>(
        `SELECT r.id, r.name, r.description, r.system, r.permissions,
                (SELECT count(*)::text FROM bindings b WHERE b.role_id = r.id) AS "bindingCount"
           FROM roles r
          ORDER BY r.system DESC, r.name ASC`,
      )
      return rows.map(r => {
        const perms = storedPermissions(r.permissions)
        return {
          id: r.id,
          name: r.name,
          description: r.description,
          system: r.system,
          scope: storedRoleScope(perms),
          permissions: perms,
          bindingCount: Number(r.bindingCount),
        }
      })
    },

    async createRole(actorId, input, auditActor) {
      const parsed = parsePermissions(input.permissions)
      if (!parsed.ok) throw new ApiProblem('invalidInput', { detail: parsed.error })
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'role.write')
        try {
          const { rows: [row] } = await client.query<{ id: string }>(
            `INSERT INTO roles (name, description, system, permissions)
             VALUES ($1, $2, false, $3::jsonb)
             RETURNING id`,
            [input.name.trim(), (input.description ?? '').trim(), JSON.stringify(parsed.permissions)],
          )
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'rbac.role_create',
            targetType: 'Role',
            targetId: row.id,
            after: { name: input.name.trim(), scope: parsed.scope, permissions: parsed.permissions },
          })
          return {
            id: row.id,
            name: input.name.trim(),
            description: (input.description ?? '').trim(),
            system: false,
            scope: parsed.scope,
            permissions: parsed.permissions,
            bindingCount: 0,
          }
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('duplicateName', { detail: 'A role with this name already exists.' })
          }
          throw err
        }
      }, auditActor)
    },

    async updateRole(actorId, id, input, auditActor) {
      let permissionsChanged = false
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'role.write')
        const { rows: [existing] } = await client.query<{
          id: string; name: string; description: string; system: boolean; permissions: unknown; bindingCount: string
        }>(
          `SELECT id, name, description, system, permissions,
                  (SELECT count(*)::text FROM bindings b WHERE b.role_id = roles.id) AS "bindingCount"
             FROM roles WHERE id = $1`,
          [id],
        )
        if (!existing) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        if (existing.system) throw new ApiProblem('forbidden', { detail: 'System roles cannot be edited.' })

        const currentPerms = storedPermissions(existing.permissions)
        let nextPermissions = currentPerms
        let nextScope = storedRoleScope(currentPerms)
        if (input.permissions !== undefined) {
          // Mutating permissions on an already-bound custom role could grant new capabilities everywhere it is bound.
          if (Number(existing.bindingCount) > 0) {
            assertAdminAuthority(reader)
          }
          const parsed = parsePermissions(input.permissions)
          if (!parsed.ok) throw new ApiProblem('invalidInput', { detail: parsed.error })
          if (Number(existing.bindingCount) > 0 && parsed.scope !== nextScope) {
            throw new ApiProblem('conflict', { detail: 'Cannot change the scope of a role that has active bindings.' })
          }
          nextPermissions = parsed.permissions
          nextScope = parsed.scope
          permissionsChanged = true
        }

        const nextName = input.name !== undefined ? input.name.trim() : existing.name
        const nextDesc = input.description !== undefined ? input.description.trim() : existing.description
        try {
          await client.query(
            'UPDATE roles SET name = $2, description = $3, permissions = $4::jsonb WHERE id = $1',
            [id, nextName, nextDesc, JSON.stringify(nextPermissions)],
          )
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('duplicateName', { detail: 'A role with this name already exists.' })
          }
          throw err
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'rbac.role_update',
          targetType: 'Role',
          targetId: id,
          before: { name: existing.name, description: existing.description, permissions: currentPerms },
          after: { name: nextName, description: nextDesc, permissions: nextPermissions },
        })
        return {
          id,
          name: nextName,
          description: nextDesc,
          system: false,
          scope: nextScope,
          permissions: nextPermissions,
          bindingCount: Number(existing.bindingCount),
        }
      }, auditActor)
      if (permissionsChanged) hooks.onAccessChanged?.()
      return updated
    },

    async deleteRole(actorId, id, auditActor) {
      await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'role.write')
        const { rows: [existing] } = await client.query<{ name: string; system: boolean }>(
          'SELECT name, system FROM roles WHERE id = $1',
          [id],
        )
        if (!existing) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        if (existing.system) throw new ApiProblem('forbidden', { detail: 'System roles cannot be deleted.' })
        try {
          await client.query('DELETE FROM roles WHERE id = $1', [id])
        } catch (err: unknown) {
          if (isFkOrRestrictViolation(err)) {
            throw new ApiProblem('conflict', { detail: 'Remove existing bindings before deleting this role.' })
          }
          throw err
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'rbac.role_delete',
          targetType: 'Role',
          targetId: id,
          before: { name: existing.name },
        })
      }, auditActor)
    },

    async listGroups(actorId) {
      const reader = await loadReader(db, actorId)
      const allAllowed = can(reader.tree, reader.principal, 'group.read', GLOBAL)
      const allGroups = await fetchGroupsBatch(db, reader)
      if (allAllowed) return allGroups
      const visible = allGroups.filter(g => can(reader.tree, reader.principal, 'group.read', GLOBAL, { managerIds: g.managerIds }))
      if (visible.length === 0) {
        // Refuse callers who have neither global group.read nor manage any group.
        authorize(reader, 'group.read')
      }
      return visible
    },

    async createGroup(actorId, input, auditActor) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        try {
          const { rows: [row] } = await client.query<{ id: string }>(
            'INSERT INTO groups (name, description) VALUES ($1, $2) RETURNING id',
            [input.name.trim(), (input.description ?? '').trim()],
          )
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'rbac.group_create',
            targetType: 'Group',
            targetId: row.id,
            after: { name: input.name.trim(), description: (input.description ?? '').trim() },
          })
          return fetchGroup(client, reader, row.id)
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('duplicateName', { detail: 'A group with this name already exists.' })
          }
          throw err
        }
      }, auditActor)
    },

    async updateGroup(actorId, id, input, auditActor) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const existing = await fetchGroup(client, reader, id)
        if (input.name !== undefined && input.name.trim() !== existing.name) {
          authorize(reader, 'group.write')
        } else {
          authorize(reader, 'group.write', GLOBAL, { managerIds: existing.managerIds })
        }
        try {
          await client.query(
            'UPDATE groups SET name = COALESCE($2, name), description = COALESCE($3, description) WHERE id = $1',
            [id, input.name?.trim() ?? null, input.description?.trim() ?? null],
          )
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('duplicateName', { detail: 'A group with this name already exists.' })
          }
          throw err
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'rbac.group_update',
          targetType: 'Group',
          targetId: id,
          before: { name: existing.name, description: existing.description },
          after: { name: input.name?.trim() ?? existing.name, description: input.description?.trim() ?? existing.description },
        })
        return fetchGroup(client, reader, id)
      }, auditActor)
    },

    async deleteGroup(actorId, id, auditActor) {
      const removedAvatarKey = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        const { rows: [existing] } = await client.query<{
          name: string
          avatarId: string | null
          avatarStorageKey: string | null
          bindingCount: string
        }>(
          `SELECT g.name,
                  g.avatar_id AS "avatarId",
                  a.storage_key AS "avatarStorageKey",
                  (SELECT count(*)::text FROM bindings b WHERE b.group_id = g.id) AS "bindingCount"
             FROM groups g
             LEFT JOIN attachments a ON a.id = g.avatar_id
            WHERE g.id = $1`,
          [id],
        )
        if (!existing) throw new ApiProblem('notFound', { detail: 'Group not found.' })
        if (Number(existing.bindingCount) > 0) {
          throw new ApiProblem('groupInUse')
        }
        try {
          await client.query('DELETE FROM groups WHERE id = $1', [id])
        } catch (err: unknown) {
          if (isFkOrRestrictViolation(err)) throw new ApiProblem('groupInUse')
          throw err
        }
        if (existing.avatarId) {
          await client.query('DELETE FROM attachments WHERE id = $1', [existing.avatarId])
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'rbac.group_delete',
          targetType: 'Group',
          targetId: id,
          before: { name: existing.name },
        })
        return existing.avatarStorageKey
      }, auditActor)
      if (removedAvatarKey) {
        await hooks.deleteAttachmentObject?.(removedAvatarKey).catch(() => undefined)
      }
    },

    async setGroupMember(actorId, groupId, userId, present, auditActor) {
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const existing = await fetchGroup(client, reader, groupId)
        authorize(reader, 'group.write', GLOBAL, { managerIds: existing.managerIds })
        const { rows: [targetUser] } = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [userId])
        if (!targetUser) throw new ApiProblem('personNotFound')
        if (present) {
          await client.query('INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [groupId, userId])
        } else {
          await client.query('DELETE FROM group_memberships WHERE group_id = $1 AND user_id = $2', [groupId, userId])
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: present ? 'rbac.member_add' : 'rbac.member_remove',
          targetType: 'Group',
          targetId: groupId,
          after: { userId },
        })
        return fetchGroup(client, reader, groupId)
      }, auditActor)
      if (!present) hooks.onAccessChanged?.(userId)
      return updated
    },

    async setGroupManager(actorId, groupId, userId, present, auditActor) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        await fetchGroup(client, reader, groupId)
        const { rows: [targetUser] } = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [userId])
        if (!targetUser) throw new ApiProblem('personNotFound')
        if (present) {
          await client.query('INSERT INTO group_managers (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [groupId, userId])
        } else {
          await client.query('DELETE FROM group_managers WHERE group_id = $1 AND user_id = $2', [groupId, userId])
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: present ? 'rbac.manager_add' : 'rbac.manager_remove',
          targetType: 'Group',
          targetId: groupId,
          after: { userId },
        })
        return fetchGroup(client, reader, groupId)
      }, auditActor)
    },

    async listBindings(actorId, filter = {}) {
      const reader = await loadReader(db, actorId)
      const where: string[] = []
      const params: unknown[] = []
      let isInherited: ((row: BindingRow) => boolean) | undefined
      let forceNonRemovable: ((row: BindingRow) => boolean) | undefined

      if (filter.kind === 'global') {
        where.push('b.node_id IS NULL AND b.space_id IS NULL AND b.document_id IS NULL')
      } else if (filter.kind === 'organization') {
        if (filter.targetId) {
          if (!reader.tree.has(filter.targetId)) return []
          const ancestors = reader.tree.path(filter.targetId).map(n => n.id).filter(id => id !== filter.targetId)
          const descendants = reader.tree.subtree(filter.targetId).filter(id => id !== filter.targetId)
          params.push(filter.targetId, ancestors, descendants)
          const pTarget = params.length - 2
          const pAnc = params.length - 1
          const pDesc = params.length
          where.push(
            `(b.node_id = $${pTarget}
              OR (b.node_id = ANY($${pAnc}::uuid[]) AND b.reach = 'descendants')
              OR (b.node_id = ANY($${pDesc}::uuid[]) AND b.reach = 'ancestors'))`,
          )
          isInherited = row => row.nodeId !== filter.targetId
        } else {
          where.push('b.node_id IS NOT NULL')
        }
      } else if (filter.kind === 'space') {
        if (filter.targetId) {
          const { rows: [sp] } = await db.query<{ orgNodeId: string | null }>(
            'SELECT org_node_id AS "orgNodeId" FROM spaces WHERE id = $1',
            [filter.targetId],
          )
          if (!sp) return []
          params.push(filter.targetId)
          const pSpace = params.length
          if (sp.orgNodeId && reader.tree.has(sp.orgNodeId)) {
            const pathIds = reader.tree.path(sp.orgNodeId).map(n => n.id)
            const subtreeIds = reader.tree.subtree(sp.orgNodeId)
            params.push(sp.orgNodeId, pathIds, subtreeIds)
            const pOrg = params.length - 2
            const pPath = params.length - 1
            const pSub = params.length
            where.push(
              `(b.space_id = $${pSpace}
                OR (b.node_id = $${pOrg} AND b.reach = 'self')
                OR (b.node_id = ANY($${pPath}::uuid[]) AND b.reach = 'descendants')
                OR (b.node_id = ANY($${pSub}::uuid[]) AND b.reach = 'ancestors'))`,
            )
          } else {
            where.push(`b.space_id = $${pSpace}`)
          }
          isInherited = row => row.spaceId !== filter.targetId
        } else {
          where.push('b.space_id IS NOT NULL')
        }
      } else if (filter.kind === 'document') {
        if (filter.targetId) {
          const { rows: [doc] } = await db.query<{ spaceId: string; orgNodeId: string | null }>(
            `SELECT d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId"
               FROM documents d JOIN spaces sp ON sp.id = d.space_id
              WHERE d.id = $1`,
            [filter.targetId],
          )
          if (!doc) return []
          params.push(filter.targetId, doc.spaceId)
          const pDoc = params.length - 1
          const pSpace = params.length
          if (doc.orgNodeId && reader.tree.has(doc.orgNodeId)) {
            const pathIds = reader.tree.path(doc.orgNodeId).map(n => n.id)
            const subtreeIds = reader.tree.subtree(doc.orgNodeId)
            params.push(doc.orgNodeId, pathIds, subtreeIds)
            const pOrg = params.length - 2
            const pPath = params.length - 1
            const pSub = params.length
            where.push(
              `((b.document_id = $${pDoc} OR $${pDoc} = ANY(document_scope_ids(b.document_id, b.document_reach, b.excluded_ids)))
                OR b.space_id = $${pSpace}
                OR (b.node_id = $${pOrg} AND b.reach = 'self')
                OR (b.node_id = ANY($${pPath}::uuid[]) AND b.reach = 'descendants')
                OR (b.node_id = ANY($${pSub}::uuid[]) AND b.reach = 'ancestors'))`,
            )
          } else {
            where.push(`((b.document_id = $${pDoc} OR $${pDoc} = ANY(document_scope_ids(b.document_id, b.document_reach, b.excluded_ids))) OR b.space_id = $${pSpace})`)
          }
          isInherited = row => row.documentId !== filter.targetId
        } else {
          where.push('b.document_id IS NOT NULL')
        }
      }

      if (filter.userId) {
        params.push(filter.userId)
        const pUser = params.length
        where.push(
          `((b.subject = 'user' AND b.user_id = $${pUser})
            OR (b.subject = 'group' AND b.group_id IN (
              SELECT gm.group_id FROM group_memberships gm WHERE gm.user_id = $${pUser}
            )))`,
        )
        const prevInherited = isInherited
        isInherited = row => row.subject === 'group' || (prevInherited?.(row) ?? false)
        forceNonRemovable = row => row.subject === 'group'
      }
      if (filter.groupId) {
        params.push(filter.groupId)
        where.push(`b.subject = 'group' AND b.group_id = $${params.length}`)
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
      const filterRoleScope: CapabilityScope | undefined =
        filter.targetId && (filter.kind === 'document' || filter.kind === 'space')
          ? filter.kind
          : undefined
      return fetchBindings(db, reader, whereSql, params, { isInherited, forceNonRemovable, filterRoleScope })
    },

    async createBinding(actorId, input, auditActor) {
      let shareEvent: {
        actorId: string
        actorName: string
        documentId: string
        subject: { type: 'user'; id: string } | { type: 'group'; id: string }
        roleName: string
      } | null = null
      const view = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const { rows: [role] } = await client.query<{ id: string; name: string; permissions: unknown }>(
          'SELECT id, name, permissions FROM roles WHERE id = $1',
          [input.roleId],
        )
        if (!role) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        const rolePerms = storedPermissions(role.permissions)
        if (rolePerms.length === 0) throw new ApiProblem('invalidInput', { detail: 'Role has no valid permissions.' })

        if (input.subject.type === 'user') {
          const { rows: [u] } = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [input.subject.id])
          if (!u) throw new ApiProblem('personNotFound')
        } else if (input.subject.type === 'group') {
          const { rows: [g] } = await client.query<{ id: string }>('SELECT id FROM groups WHERE id = $1', [input.subject.id])
          if (!g) throw new ApiProblem('notFound', { detail: 'Group not found.' })
        }

        const { place, resource } = await resolvePlace(client, input.scope)
        if (input.scope.kind === 'document') {
          await checkDocumentGrant(client, reader, input.scope.documentId, input.scope, 'doc-binding.write', rolePerms)
        }
        const shapeProblem = bindingShapeProblem(rolePerms, place)
        if (shapeProblem) throw new ApiProblem('invalidInput', { detail: shapeProblem })
        const authProblem = bindingAuthorityProblem(reader.tree, reader.principal, place, resource)
        if (authProblem) throw new ApiProblem('missingCapability', { detail: authProblem })

        try {
          const { rows: [inserted] } = await client.query<{ id: string }>(
            `INSERT INTO bindings (${BINDING_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            bindingValues(input.subject, role.id, input.scope),
          )
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'rbac.bind',
            targetType: 'Binding',
            targetId: inserted.id,
            after: { subject: input.subject, roleName: role.name, scope: input.scope },
          })
          if (input.scope.kind === 'document' && input.subject.type !== 'anyone') {
            const { rows: [actorRow] } = await client.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [actorId])
            shareEvent = {
              actorId,
              actorName: actorRow?.name ?? 'Someone',
              documentId: input.scope.documentId,
              subject: input.subject,
              roleName: role.name,
            }
          }
          const [createdView] = await fetchBindings(client, await loadReader(client, actorId), 'WHERE b.id = $1', [inserted.id], { skipReadFilter: true })
          return createdView
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ApiProblem('conflict', { detail: 'This role binding already exists.' })
          }
          throw err
        }
      }, auditActor)
      if (shareEvent) hooks.onDocumentShared?.(shareEvent)
      return view
    },

    async deleteBinding(actorId, bindingId, auditActor) {
      await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const { rows: [row] } = await client.query<{
          subject: string
          userId: string | null
          groupId: string | null
          roleName: string
          nodeId: string | null
          reach: OrgReach | null
          spaceId: string | null
          spaceOrgNodeId: string | null
          spaceOwnerId: string | null
          documentId: string | null
          docSpaceId: string | null
          docOrgNodeId: string | null
          docOwnerId: string | null
        }>(
          `SELECT b.subject, b.user_id AS "userId", b.group_id AS "groupId", r.name AS "roleName",
                  b.node_id AS "nodeId", b.reach,
                  b.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId",
                  b.document_id AS "documentId", d.space_id AS "docSpaceId", dsp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
             FROM bindings b
             JOIN roles r ON r.id = b.role_id
             LEFT JOIN spaces sp ON sp.id = b.space_id
             LEFT JOIN documents d ON d.id = b.document_id
             LEFT JOIN spaces dsp ON dsp.id = d.space_id
            WHERE b.id = $1`,
          [bindingId],
        )
        if (!row) throw new ApiProblem('notFound', { detail: 'Binding not found.' })
        const place: Place =
          row.documentId && row.docSpaceId
            ? { kind: 'document', documentId: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
            : row.spaceId
              ? { kind: 'space', spaceId: row.spaceId, orgNodeId: row.spaceOrgNodeId }
              : row.nodeId && row.reach
                ? { kind: 'organization', nodeId: row.nodeId, reach: row.reach }
                : { kind: 'global' }
        const resource: ResourceContext | undefined =
          row.documentId ? { ownerId: row.docOwnerId } : row.spaceId ? { ownerId: row.spaceOwnerId } : undefined
        const authProblem = bindingAuthorityProblem(reader.tree, reader.principal, place, resource)
        if (authProblem) throw new ApiProblem('missingCapability', { detail: authProblem })
        await client.query('DELETE FROM bindings WHERE id = $1', [bindingId])
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'rbac.unbind',
          targetType: 'Binding',
          targetId: bindingId,
          before: { subject: row.subject, userId: row.userId, groupId: row.groupId, roleName: row.roleName, scope: bindingScope(place) },
        })
      }, auditActor)
      hooks.onBindingRemoved?.(bindingId)
    },

    async listUsers(actorId) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'user.read')
      return fetchUsers(db)
    },

    async createUser(actorId, input, auditActor) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        if (input.orgNodeId && !reader.tree.has(input.orgNodeId)) {
          throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        }
        const created = await accounts.createAccount(client, {
          username: input.username,
          name: input.name,
          email: input.email ?? null,
          password: input.password,
          orgNodeId: input.orgNodeId,
        })
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'user.create',
          targetType: 'User',
          targetId: created.id,
          after: { username: input.username.trim(), name: input.name.trim(), hasPassword: Boolean(input.password) },
        })
        const [user] = await fetchUsers(client, created.id)
        return user
      }, auditActor)
    },

    async updateUser(actorId, userId, patch, auditActor) {
      let passwordChanged = false
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        const [existing] = await fetchUsers(client, userId)
        if (!existing) throw new ApiProblem('personNotFound')

        // Delegated `user.write` holders cannot reset passwords or modify privileged admin accounts.
        const targetPrincipal = await loadPrincipal(client, userId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal) && (patch.password !== undefined || actorId !== userId)) {
          assertAdminAuthority(reader)
        }
        if (patch.orgNodeId !== undefined && !reader.tree.has(patch.orgNodeId)) {
          throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        }
        if (patch.name !== undefined || patch.email !== undefined || patch.orgNodeId !== undefined) {
          await client.query(
            `UPDATE users
                SET name = COALESCE($2, name),
                    email_verified_at = CASE WHEN $3::boolean AND email IS DISTINCT FROM $4 THEN NULL ELSE email_verified_at END,
                    email = CASE WHEN $3::boolean THEN $4 ELSE email END,
                    org_node_id = COALESCE($5, org_node_id)
              WHERE id = $1`,
            [userId, patch.name?.trim() ?? null, patch.email !== undefined, patch.email ?? null, patch.orgNodeId ?? null],
          )
        }
        if (patch.password) {
          await accounts.setPassword({ userId, username: existing.username, password: patch.password }, client)
          // Revoke all existing sessions on admin password reset.
          await accounts.revokeUserSessions(userId, { client })
          passwordChanged = true
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'user.password_reset',
            targetType: 'User',
            targetId: userId,
          })
        }
        if (patch.name !== undefined || patch.email !== undefined || patch.orgNodeId !== undefined) {
          await writeAudit(client, actorOf(actorId, auditActor), {
            action: 'user.update',
            targetType: 'User',
            targetId: userId,
            before: { name: existing.name, email: existing.email, orgNodeId: existing.orgNodeId },
            after: {
              name: patch.name?.trim() ?? existing.name,
              email: patch.email !== undefined ? patch.email : existing.email,
              orgNodeId: patch.orgNodeId ?? existing.orgNodeId,
            },
          })
        }
        const [next] = await fetchUsers(client, userId)
        return next
      }, auditActor)
      if (passwordChanged) hooks.onAccessChanged?.(userId)
      return updated
    },

    async setUserDisabled(actorId, userId, disabled, auditActor) {
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        if (disabled && actorId === userId) {
          throw new ApiProblem('conflict', { detail: 'You cannot disable your own account.' })
        }
        const [existing] = await fetchUsers(client, userId)
        if (!existing) throw new ApiProblem('personNotFound')
        const targetPrincipal = await loadPrincipal(client, userId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal)) assertAdminAuthority(reader)
        await client.query(
          'UPDATE users SET disabled_at = CASE WHEN $2::boolean THEN COALESCE(disabled_at, now()) ELSE NULL END WHERE id = $1',
          [userId, disabled],
        )
        let revokedSessions = 0
        let revokedTokens = 0
        if (disabled) {
          revokedSessions = await accounts.revokeUserSessions(userId, { client })
          const res = await client.query('DELETE FROM personal_access_tokens WHERE user_id = $1', [userId])
          revokedTokens = res.rowCount ?? 0
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: disabled ? 'user.disable' : 'user.enable',
          targetType: 'User',
          targetId: userId,
          before: { disabled: existing.disabledAt !== null },
          after: { disabled, ...(disabled && { revokedSessions, revokedTokens }) },
        })
        const [next] = await fetchUsers(client, userId)
        return next
      }, auditActor)
      if (disabled) hooks.onAccessChanged?.(userId)
      return updated
    },

    async transferUserOwnership(actorId, fromUserId, toUserId, auditActor) {
      if (fromUserId === toUserId) {
        throw new ApiProblem('invalidInput', { detail: 'Source and destination users must be different.' })
      }
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        const [fromUser] = await fetchUsers(client, fromUserId)
        if (!fromUser) throw new ApiProblem('personNotFound')
        const targetPrincipal = await loadPrincipal(client, fromUserId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal)) assertAdminAuthority(reader)
        const [toUser] = await fetchUsers(client, toUserId)
        if (!toUser) throw new ApiProblem('personNotFound', { detail: 'Target owner not found.' })
        if (toUser.disabledAt !== null) {
          throw new ApiProblem('conflict', { detail: 'Cannot transfer ownership to a disabled user.' })
        }
        const docsRes = await client.query<{ id: string }>(
          'UPDATE documents SET owner_id = $2 WHERE owner_id = $1 RETURNING id',
          [fromUserId, toUserId],
        )
        const spacesRes = await client.query(
          `UPDATE spaces SET owner_id = $2 WHERE owner_id = $1 AND kind = 'wiki'`,
          [fromUserId, toUserId],
        )
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'user.ownership_transfer',
          targetType: 'User',
          targetId: fromUserId,
          after: {
            toUserId,
            toUsername: toUser.username,
            transferredDocuments: docsRes.rows.length,
            transferredSpaces: spacesRes.rowCount ?? 0,
          },
        })
        return {
          docIds: docsRes.rows.map(r => r.id),
          transferredDocuments: docsRes.rows.length,
          transferredSpaces: spacesRes.rowCount ?? 0,
        }
      }, auditActor)
      if (result.docIds.length > 0) hooks.onDocsChanged?.(result.docIds)
      hooks.onAccessChanged?.(fromUserId)
      return {
        transferredDocuments: result.transferredDocuments,
        transferredSpaces: result.transferredSpaces,
      }
    },

    async removeUserPassword(actorId, userId, auditActor) {
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        const [existing] = await fetchUsers(client, userId)
        if (!existing) throw new ApiProblem('personNotFound')
        const targetPrincipal = await loadPrincipal(client, userId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal)) assertAdminAuthority(reader)
        if (actorId === userId && !existing.hasOidc) {
          throw new ApiProblem('conflict', { detail: 'You cannot remove your only sign-in method.' })
        }
        await accounts.removePassword(userId, client)
        await accounts.revokeUserSessions(userId, { client })
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'user.password_remove',
          targetType: 'User',
          targetId: userId,
        })
        const [next] = await fetchUsers(client, userId)
        return next
      }, auditActor)
      hooks.onAccessChanged?.(userId)
      return updated
    },

    async revokeUserSessions(actorId, userId, auditActor) {
      const revoked = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        const [existing] = await fetchUsers(client, userId)
        if (!existing) throw new ApiProblem('personNotFound')
        const targetPrincipal = await loadPrincipal(client, userId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal) && actorId !== userId) assertAdminAuthority(reader)
        const count = await accounts.revokeUserSessions(userId, { client })
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'user.sessions_revoke',
          targetType: 'User',
          targetId: userId,
          after: { revoked: count },
        })
        return count
      }, auditActor)
      hooks.onAccessChanged?.(userId)
      return { revoked }
    },

    async deleteUser(actorId, userId, auditActor) {
      const cascadedStorageKeys = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        if (actorId === userId) {
          throw new ApiProblem('conflict', { detail: 'You cannot delete your own account.' })
        }
        const [existing] = await fetchUsers(client, userId)
        if (!existing) throw new ApiProblem('personNotFound')
        const targetPrincipal = await loadPrincipal(client, userId)
        if (isPrivilegedAccount(reader.tree, targetPrincipal)) assertAdminAuthority(reader)
        const filesRes = await client.query<{ storageKey: string }>(
          `WITH avatar AS (
             DELETE FROM attachments WHERE id = (SELECT avatar_id FROM users WHERE id = $1) RETURNING storage_key
           )
           SELECT storage_key AS "storageKey" FROM avatar
           UNION ALL
           SELECT a.storage_key FROM attachments a
             JOIN documents d ON d.id = a.document_id
             JOIN spaces s ON s.id = d.space_id WHERE s.owner_id = $1`,
          [userId],
        )
        try {
          await client.query('DELETE FROM users WHERE id = $1', [userId])
        } catch (err: unknown) {
          if (isFkOrRestrictViolation(err)) {
            throw new ApiProblem('conflict', { detail: 'Reassign or delete documents owned by this user before deleting the account.' })
          }
          throw err
        }
        await writeAudit(client, actorOf(actorId, auditActor), {
          action: 'user.delete',
          targetType: 'User',
          targetId: userId,
          before: { username: existing.username, name: existing.name },
        })
        return filesRes.rows.map(r => r.storageKey)
      }, auditActor)
      for (const key of cascadedStorageKeys) {
        await hooks.deleteAttachmentObject?.(key).catch(() => undefined)
      }
      hooks.onAccessChanged?.(userId)
    },

    async setFullAdmin(actorId, userId, admin, auditActor) {
      const updated = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        assertAdminAuthority(reader)
        if (!admin && actorId === userId) {
          throw new ApiProblem('conflict', { detail: 'You cannot demote yourself.' })
        }
        const [target] = await fetchUsers(client, userId)
        if (!target) throw new ApiProblem('personNotFound')
        if (admin) {
          for (const grant of ADMINISTRATOR) {
            await bindSystemRole(client, { type: 'user', id: userId }, grant.role, grant.place)
          }
        } else {
          // Scope deletion strictly to global + root-descendants system admin grants so personal
          // spaces (`SpaceAdmin`+`DocManager` on personal space) and team grants stay intact.
          await client.query(
            `DELETE FROM bindings b
              USING roles r
              WHERE b.role_id = r.id
                AND b.subject = 'user'
                AND b.user_id = $1
                AND r.system = true
                AND (
                  (r.name = 'GlobalAdmin' AND b.node_id IS NULL AND b.space_id IS NULL AND b.document_id IS NULL)
                  OR (
                    r.name = ANY($2::text[])
                    AND b.node_id = org_root()
                    AND b.reach = 'descendants'
                    AND b.space_id IS NULL
                    AND b.document_id IS NULL
                  )
                )`,
            [userId, ['OrgAdmin', 'SpaceAdmin', 'DocManager']],
          )
        }
        await writeAudit(client, actorOf(actorId, auditActor ?? SYSTEM_ACTOR), {
          action: admin ? 'user.admin_grant' : 'user.admin_revoke',
          targetType: 'User',
          targetId: userId,
          before: { isFullAdmin: target.isFullAdmin },
          after: { isFullAdmin: admin },
        })
        const [next] = await fetchUsers(client, userId)
        return next
      }, auditActor)
      if (!admin) hooks.onAccessChanged?.(userId)
      return updated
    },

    async lookupPeople(actorId, query, options = {}) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'people.read')
      const cleaned = query.trim().toLowerCase()
      const escaped = escapeLike(cleaned)
      const pattern = `%${escaped}%`
      const prefixPattern = `${escaped}%`
      const [usersRes, groupsRes] = await Promise.all([
        db.query<{ id: string; name: string; username: string; email: string | null; avatarId: string | null }>(
          `SELECT id, name, username, email, avatar_id AS "avatarId"
             FROM users u
            WHERE u.disabled_at IS NULL
              AND (lower(u.name) LIKE $1 ESCAPE '\\' OR lower(u.username) LIKE $1 ESCAPE '\\' OR lower(COALESCE(u.email, '')) LIKE $1 ESCAPE '\\')
              AND ($3::uuid IS NULL OR NOT EXISTS (
                SELECT 1 FROM group_memberships gm WHERE gm.group_id = $3 AND gm.user_id = u.id
              ))
            ORDER BY
              (lower(u.username) = $4 OR lower(u.name) = $4) DESC,
              (lower(u.username) LIKE $2 ESCAPE '\\' OR lower(u.name) LIKE $2 ESCAPE '\\') DESC,
              u.name ASC
            LIMIT 15`,
          [pattern, prefixPattern, options.excludeGroupId ?? null, cleaned],
        ),
        options.excludeGroupId
          ? Promise.resolve({ rows: [] as Array<{ id: string; name: string; description: string; avatarId: string | null }> })
          : db.query<{ id: string; name: string; description: string; avatarId: string | null }>(
              `SELECT id, name, description, avatar_id AS "avatarId"
                 FROM groups
                WHERE lower(name) LIKE $1 ESCAPE '\\'
                ORDER BY (lower(name) LIKE $2 ESCAPE '\\') DESC, name ASC
                LIMIT 10`,
              [pattern, prefixPattern],
            ),
      ])
      return [
        ...usersRes.rows.map(u => ({
          kind: 'user' as const,
          id: u.id,
          name: u.name,
          handle: u.username,
          subtitle: u.email ?? `@${u.username}`,
          ...(u.avatarId && { avatar: attachmentUrl(u.avatarId) }),
        })),
        ...groupsRes.rows.map(g => ({
          kind: 'group' as const,
          id: g.id,
          name: g.name,
          handle: g.name,
          subtitle: g.description || 'Group',
          ...(g.avatarId && { avatar: attachmentUrl(g.avatarId) }),
        })),
      ]
    },

    async explainAccess(actorId, { userId, capability, kind, targetId }) {
      const capScope = scopeOf(capability)
      if (capScope !== kind) {
        throw new ApiProblem('invalidInput', { detail: `Capability "${capability}" (${capScope}) cannot be evaluated on target kind "${kind}".` })
      }

      const actorReader = await loadReader(db, actorId)

      let target: Target = GLOBAL
      let resource: ResourceContext | undefined
      let parentSpaceOwnerId: string | null = null
      if (kind === 'organization') {
        if (!targetId || !actorReader.tree.has(targetId)) {
          throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        }
        target = atOrg(targetId)
      } else if (kind === 'space') {
        if (!targetId) throw new ApiProblem('invalidInput', { detail: 'targetId is required for space scope.' })
        const { rows: [sp] } = await db.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1',
          [targetId],
        )
        if (!sp) throw new ApiProblem('spaceNotFound')
        target = onSpace(sp)
        resource = { ownerId: sp.ownerId }
        parentSpaceOwnerId = sp.ownerId
        // Mask existence of private spaces unreadable by the caller.
        if (!can(actorReader.tree, actorReader.principal, 'space-binding.read', target, resource)) {
          throw new ApiProblem('spaceNotFound')
        }
      } else if (kind === 'document') {
        if (!targetId) throw new ApiProblem('invalidInput', { detail: 'targetId is required for document scope.' })
        const { rows: [d] } = await db.query<{
          id: string
          spaceId: string
          orgNodeId: string | null
          ownerId: string
          spaceOwnerId: string | null
        }>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId",
                  d.owner_id AS "ownerId", sp.owner_id AS "spaceOwnerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1`,
          [targetId],
        )
        if (!d) throw new ApiProblem('documentNotFound')
        target = onDocument(d)
        resource = { ownerId: d.ownerId }
        parentSpaceOwnerId = d.spaceOwnerId
        // Mask existence of private documents unreadable by the caller.
        if (!can(actorReader.tree, actorReader.principal, 'doc-binding.read', target, resource)) {
          throw new ApiProblem('documentNotFound')
        }
      } else {
        const [readCap, readTarget] = bindingCapability(target, 'read')
        authorize(actorReader, readCap, readTarget)
      }

      if (kind === 'organization') {
        const [readCap, readTarget] = bindingCapability(target, 'read')
        authorize(actorReader, readCap, readTarget)
      }

      if (userId) {
        const { rows: [exists] } = await db.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [userId])
        if (!exists) throw new ApiProblem('personNotFound')
      }

      const subjectPrincipal = await loadPrincipal(db, userId)
      const explained = explainBindings(actorReader.tree, subjectPrincipal, capability, target)
      const hasUnconditional = explained.some(item => item.conditions.length === 0)
      const allowed = can(actorReader.tree, subjectPrincipal, capability, target, resource)
      const visible = explained.filter(({ binding }) => {
        const placeTarget: Target =
          binding.place.kind === 'global'
            ? GLOBAL
            : binding.place.kind === 'organization'
              ? atOrg(binding.place.nodeId)
              : binding.place.kind === 'space'
                ? { kind: 'space', spaceId: binding.place.spaceId, orgNodeId: binding.place.orgNodeId }
                : { kind: 'document', documentId: binding.place.documentId, spaceId: binding.place.spaceId, orgNodeId: binding.place.orgNodeId }
        const placeResource: ResourceContext | undefined =
          binding.place.kind === 'document'
            ? { ownerId: binding.place.anchorOwnerId }
            : binding.place.kind === 'space'
              ? { ownerId: parentSpaceOwnerId }
              : undefined
        const [cap] = bindingCapability(placeTarget, 'read')
        return can(actorReader.tree, actorReader.principal, cap, placeTarget, placeResource)
      })
      return {
        allowed,
        ...(explained.length > 0 && !hasUnconditional && { conditional: true }),
        capability,
        grants: visible.map(({ binding, conditions }) => ({
          bindingId: binding.id,
          roleName: binding.roleName,
          via: binding.via,
          scope: bindingScope(binding.place),
          conditions,
        })),
      }
    },
  }
}
