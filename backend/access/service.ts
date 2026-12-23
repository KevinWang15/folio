import type {
  BindingView,
  ExplainResponse,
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
  type BindingScope,
  type Capability,
  type OrgReach,
  type Permission,
} from '#shared/capabilities.ts'
import { attachmentUrl } from '#shared/notifications.ts'
import { transaction, type Client, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { Accounts } from '../auth/accounts.ts'
import { authorize } from './authorize.ts'
import { loadPrincipal, loadReader, loadTree, type Reader } from './load.ts'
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
  onDocument,
  onSpace,
  type Place,
  type ResourceContext,
  type Target,
} from './policy.ts'
import { ADMINISTRATOR, BINDING_COLUMNS, bindingValues, bindSystemRole } from './roles.ts'

const ACCESS_LOCK = 901_234_567

async function withAccessLock<T>(db: Database, work: (client: Client) => Promise<T>): Promise<T> {
  return transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [ACCESS_LOCK])
    return work(client)
  })
}

export interface AccessService {
  getOrgTree(actorId: string | null): Promise<OrgTreeView>
  createOrgNode(actorId: string, parentId: string, name: string): Promise<OrgTreeView>
  updateOrgNode(actorId: string, id: string, patch: { name?: string; parentId?: string }): Promise<OrgTreeView>
  deleteOrgNode(actorId: string, id: string): Promise<OrgTreeView>

  listRoles(actorId: string): Promise<RoleView[]>
  createRole(actorId: string, input: { name: string; description?: string; permissions: unknown[] }): Promise<RoleView>
  updateRole(actorId: string, id: string, input: { name?: string; description?: string; permissions?: unknown[] }): Promise<RoleView>
  deleteRole(actorId: string, id: string): Promise<void>

  listGroups(actorId: string): Promise<GroupView[]>
  createGroup(actorId: string, input: { name: string; description?: string }): Promise<GroupView>
  updateGroup(actorId: string, id: string, input: { name?: string; description?: string }): Promise<GroupView>
  deleteGroup(actorId: string, id: string): Promise<void>
  setGroupMember(actorId: string, groupId: string, userId: string, present: boolean): Promise<GroupView>
  setGroupManager(actorId: string, groupId: string, userId: string, present: boolean): Promise<GroupView>

  listBindings(actorId: string, filter?: { kind?: BindingScope['kind']; targetId?: string; userId?: string; groupId?: string }): Promise<BindingView[]>
  createBinding(actorId: string, input: NewBinding): Promise<BindingView>
  deleteBinding(actorId: string, bindingId: string): Promise<void>

  listUsers(actorId: string): Promise<ManagedUserView[]>
  createUser(actorId: string, input: { name: string; username: string; email?: string; password?: string; orgNodeId?: string }): Promise<ManagedUserView>
  updateUser(actorId: string, userId: string, patch: { name?: string; email?: string | null; orgNodeId?: string; password?: string }): Promise<ManagedUserView>
  setFullAdmin(actorId: string, userId: string, admin: boolean): Promise<ManagedUserView>

  lookupPeople(actorId: string, query: string): Promise<PersonLookupItem[]>
  explainAccess(actorId: string, params: { userId: string | null; capability: Capability; kind: Target['kind']; targetId?: string }): Promise<ExplainResponse>
}

export function createAccessService(db: Database, accounts: Accounts, onOrgChanged?: () => void): AccessService {
  async function loadOrgView(client: Client, reader: Reader): Promise<OrgTreeView> {
    const allowed = grantedOrgNodes(reader.tree, reader.principal, 'org.read')
    const [memberCounts, spaceCounts] = await Promise.all([
      client.query<{ orgNodeId: string; count: string }>('SELECT org_node_id AS "orgNodeId", count(*)::text FROM users GROUP BY org_node_id'),
      client.query<{ orgNodeId: string; count: string }>('SELECT org_node_id AS "orgNodeId", count(*)::text FROM spaces WHERE org_node_id IS NOT NULL GROUP BY org_node_id'),
    ])
    const membersByOrg = new Map(memberCounts.rows.map(r => [r.orgNodeId, Number(r.count)]))
    const spacesByOrg = new Map(spaceCounts.rows.map(r => [r.orgNodeId, Number(r.count)]))

    // Include allowed nodes plus their ancestor chain for readable paths (never leak root when allowed is empty).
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

  async function fetchBindings(client: Client, reader: Reader, whereSql: string, params: unknown[]): Promise<BindingView[]> {
    const { rows } = await client.query<{
      id: string
      subject: 'user' | 'group' | 'anyone'
      userId: string | null
      userName: string | null
      userUsername: string | null
      groupId: string | null
      groupName: string | null
      roleId: string
      roleName: string
      permissions: Permission[]
      nodeId: string | null
      reach: OrgReach | null
      spaceId: string | null
      spaceName: string | null
      spaceOrgNodeId: string | null
      spaceOwnerId: string | null
      documentId: string | null
      documentTitle: string | null
      docSpaceId: string | null
      docOrgNodeId: string | null
      docOwnerId: string | null
      createdAt: Date
    }>(
      `SELECT b.id, b.subject,
              b.user_id AS "userId", u.name AS "userName", u.username AS "userUsername",
              b.group_id AS "groupId", g.name AS "groupName",
              r.id AS "roleId", r.name AS "roleName", r.permissions,
              b.node_id AS "nodeId", b.reach,
              b.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId",
              b.document_id AS "documentId", d.title AS "documentTitle", d.space_id AS "docSpaceId", dsp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId",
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
      let target: Target
      let scope: BindingScope
      let scopeLabel: string
      let resource: ResourceContext | undefined
      if (row.documentId !== null && row.docSpaceId) {
        target = onDocument({ id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId })
        scope = { kind: 'document', documentId: row.documentId }
        scopeLabel = row.documentTitle ?? row.documentId
        resource = { ownerId: row.docOwnerId }
      } else if (row.spaceId !== null) {
        target = onSpace({ id: row.spaceId, orgNodeId: row.spaceOrgNodeId })
        scope = { kind: 'space', spaceId: row.spaceId }
        scopeLabel = row.spaceName ?? row.spaceId
        resource = { ownerId: row.spaceOwnerId }
      } else if (row.nodeId !== null && row.reach !== null) {
        target = atOrg(row.nodeId)
        scope = { kind: 'organization', nodeId: row.nodeId, reach: row.reach }
        scopeLabel = `${reader.tree.pathNames(row.nodeId).join(' / ')} (${row.reach})`
      } else {
        target = GLOBAL
        scope = { kind: 'global' }
        scopeLabel = 'Global'
      }

      const [readCap] = bindingCapability(target, 'read')
      if (!can(reader.tree, reader.principal, readCap, target, resource)) continue

      const subject: BindingView['subject'] =
        row.subject === 'anyone'
          ? { type: 'anyone' }
          : row.subject === 'group' && row.groupId
            ? { type: 'group', id: row.groupId, name: row.groupName ?? '' }
            : { type: 'user', id: row.userId ?? '', name: row.userName ?? '', username: row.userUsername ?? '' }

      views.push({
        id: row.id,
        subject,
        role: { id: row.roleId, name: row.roleName, scope: roleScope(row.permissions) ?? 'global' },
        scope,
        scopeLabel,
        createdAt: row.createdAt.toISOString(),
      })
    }
    return views
  }

  async function fetchGroup(client: Client, groupId: string): Promise<GroupView> {
    const { rows: [g] } = await client.query<{ id: string; name: string; description: string }>(
      'SELECT id, name, description FROM groups WHERE id = $1',
      [groupId],
    )
    if (!g) throw new ApiProblem('notFound', { detail: 'Group not found.' })
    const [membersRes, managersRes] = await Promise.all([
      client.query<{ id: string; name: string; username: string; avatarId: string | null }>(
        `SELECT u.id, u.name, u.username, u.avatar_id AS "avatarId"
           FROM group_memberships gm
           JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id = $1
          ORDER BY u.name ASC`,
        [groupId],
      ),
      client.query<{ userId: string }>('SELECT user_id AS "userId" FROM group_managers WHERE group_id = $1', [groupId]),
    ])
    const managerSet = new Set(managersRes.rows.map(r => r.userId))
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      memberCount: membersRes.rows.length,
      managerIds: [...managerSet],
      members: membersRes.rows.map(m => ({
        id: m.id,
        name: m.name,
        username: m.username,
        ...(m.avatarId && { avatar: attachmentUrl(m.avatarId) }),
        isManager: managerSet.has(m.id),
      })),
    }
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
      createdAt: Date
      lastSignedInAt: Date | null
      lastActiveAt: Date | null
    }>(
      `SELECT u.id, u.name, u.username, u.email, u.given_name AS "givenName",
              u.avatar_id AS "avatarId", u.org_node_id AS "orgNodeId",
              EXISTS (SELECT 1 FROM user_passwords up WHERE up.user_id = u.id) AS "hasPassword",
              EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS "hasOidc",
              u.created_at AS "createdAt",
              u.last_signed_in_at AS "lastSignedInAt",
              u.last_active_at AS "lastActiveAt"
         FROM users u
        ${singleId ? 'WHERE u.id = $1' : ''}
        ORDER BY u.name ASC`,
      singleId ? [singleId] : [],
    )
    const principals = await Promise.all(rows.map(r => loadPrincipal(client, r.id)))
    return rows.map((r, idx) => ({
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
      isFullAdmin: isFullAdministrator(tree, principals[idx]!),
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

    async createOrgNode(actorId, parentId, name) {
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        if (!reader.tree.has(parentId)) throw new ApiProblem('notFound', { detail: 'Parent organization not found.' })
        authorize(reader, 'org.write', atOrg(parentId))
        try {
          await client.query('INSERT INTO org_nodes (parent_id, name) VALUES ($1, $2)', [parentId, name.trim()])
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') throw new ApiProblem('duplicateName', { detail: 'An organization with that name already exists under this parent.' })
          throw err
        }
        return loadOrgView(client, await loadReader(client, actorId))
      })
      onOrgChanged?.()
      return result
    },

    async updateOrgNode(actorId, id, patch) {
      const result = await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const node = reader.tree.get(id)
        if (!node) throw new ApiProblem('notFound', { detail: 'Organization not found.' })
        authorize(reader, 'org.write', atOrg(node.parentId ?? id))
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
          await client.query('UPDATE org_nodes SET parent_id = $2 WHERE id = $1', [id, patch.parentId])
        }
        if (patch.name !== undefined) {
          try {
            await client.query('UPDATE org_nodes SET name = $2 WHERE id = $1', [id, patch.name.trim()])
          } catch (err: unknown) {
            if ((err as { code?: string })?.code === '23505') throw new ApiProblem('duplicateName')
            throw err
          }
        }
        return loadOrgView(client, await loadReader(client, actorId))
      })
      onOrgChanged?.()
      return result
    },

    async deleteOrgNode(actorId, id) {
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
          if ((err as { code?: string })?.code === '23503') {
            throw new ApiProblem('conflict', { detail: 'Organization still has members, spaces, or role bindings.' })
          }
          throw err
        }
        return loadOrgView(client, await loadReader(client, actorId))
      })
      onOrgChanged?.()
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
        permissions: Permission[]
        bindingCount: string
      }>(
        `SELECT r.id, r.name, r.description, r.system, r.permissions,
                (SELECT count(*)::text FROM bindings b WHERE b.role_id = r.id) AS "bindingCount"
           FROM roles r
          ORDER BY r.system DESC, r.name ASC`,
      )
      return rows.map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        system: r.system,
        scope: roleScope(r.permissions) ?? 'global',
        permissions: r.permissions,
        bindingCount: Number(r.bindingCount),
      }))
    },

    async createRole(actorId, input) {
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
          if ((err as { code?: string })?.code === '23505') throw new ApiProblem('duplicateName', { detail: 'A role with this name already exists.' })
          throw err
        }
      })
    },

    async updateRole(actorId, id, input) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'role.write')
        const { rows: [existing] } = await client.query<{
          id: string; name: string; description: string; system: boolean; permissions: Permission[]; bindingCount: string
        }>(
          `SELECT id, name, description, system, permissions,
                  (SELECT count(*)::text FROM bindings b WHERE b.role_id = roles.id) AS "bindingCount"
             FROM roles WHERE id = $1`,
          [id],
        )
        if (!existing) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        if (existing.system) throw new ApiProblem('forbidden', { detail: 'System roles cannot be edited.' })

        let nextPermissions = existing.permissions
        let nextScope = roleScope(existing.permissions)!
        if (input.permissions !== undefined) {
          const parsed = parsePermissions(input.permissions)
          if (!parsed.ok) throw new ApiProblem('invalidInput', { detail: parsed.error })
          if (Number(existing.bindingCount) > 0 && parsed.scope !== nextScope) {
            throw new ApiProblem('conflict', { detail: 'Cannot change the scope of a role that has active bindings.' })
          }
          nextPermissions = parsed.permissions
          nextScope = parsed.scope
        }

        const nextName = input.name !== undefined ? input.name.trim() : existing.name
        const nextDesc = input.description !== undefined ? input.description.trim() : existing.description
        await client.query(
          'UPDATE roles SET name = $2, description = $3, permissions = $4::jsonb WHERE id = $1',
          [id, nextName, nextDesc, JSON.stringify(nextPermissions)],
        )
        return {
          id,
          name: nextName,
          description: nextDesc,
          system: false,
          scope: nextScope,
          permissions: nextPermissions,
          bindingCount: Number(existing.bindingCount),
        }
      })
    },

    async deleteRole(actorId, id) {
      await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'role.write')
        const { rows: [existing] } = await client.query<{ system: boolean }>('SELECT system FROM roles WHERE id = $1', [id])
        if (!existing) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        if (existing.system) throw new ApiProblem('forbidden', { detail: 'System roles cannot be deleted.' })
        try {
          await client.query('DELETE FROM roles WHERE id = $1', [id])
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23503') {
            throw new ApiProblem('conflict', { detail: 'Remove existing bindings before deleting this role.' })
          }
          throw err
        }
      })
    },

    async listGroups(actorId) {
      const reader = await loadReader(db, actorId)
      const allAllowed = can(reader.tree, reader.principal, 'group.read', GLOBAL)
      const { rows } = await db.query<{ id: string }>('SELECT id FROM groups ORDER BY name ASC')
      const groups: GroupView[] = []
      for (const row of rows) {
        const g = await fetchGroup(db, row.id)
        if (allAllowed || can(reader.tree, reader.principal, 'group.read', GLOBAL, { managerIds: g.managerIds })) {
          groups.push(g)
        }
      }
      return groups
    },

    async createGroup(actorId, input) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        try {
          const { rows: [row] } = await client.query<{ id: string }>(
            'INSERT INTO groups (name, description) VALUES ($1, $2) RETURNING id',
            [input.name.trim(), (input.description ?? '').trim()],
          )
          return fetchGroup(client, row.id)
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') throw new ApiProblem('duplicateName', { detail: 'A group with this name already exists.' })
          throw err
        }
      })
    },

    async updateGroup(actorId, id, input) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const existing = await fetchGroup(client, id)
        if (input.name !== undefined && input.name.trim() !== existing.name) {
          authorize(reader, 'group.write')
        } else {
          authorize(reader, 'group.write', GLOBAL, { managerIds: existing.managerIds })
        }
        await client.query(
          'UPDATE groups SET name = COALESCE($2, name), description = COALESCE($3, description) WHERE id = $1',
          [id, input.name?.trim() ?? null, input.description?.trim() ?? null],
        )
        return fetchGroup(client, id)
      })
    },

    async deleteGroup(actorId, id) {
      await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        const { rowCount } = await client.query('DELETE FROM groups WHERE id = $1', [id])
        if (!rowCount) throw new ApiProblem('notFound', { detail: 'Group not found.' })
      })
    },

    async setGroupMember(actorId, groupId, userId, present) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const existing = await fetchGroup(client, groupId)
        authorize(reader, 'group.write', GLOBAL, { managerIds: existing.managerIds })
        if (present) {
          await client.query('INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [groupId, userId])
        } else {
          await client.query('DELETE FROM group_memberships WHERE group_id = $1 AND user_id = $2', [groupId, userId])
        }
        return fetchGroup(client, groupId)
      })
    },

    async setGroupManager(actorId, groupId, userId, present) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'group.write')
        if (present) {
          await client.query('INSERT INTO group_managers (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [groupId, userId])
        } else {
          await client.query('DELETE FROM group_managers WHERE group_id = $1 AND user_id = $2', [groupId, userId])
        }
        return fetchGroup(client, groupId)
      })
    },

    async listBindings(actorId, filter = {}) {
      const reader = await loadReader(db, actorId)
      const where: string[] = []
      const params: unknown[] = []
      if (filter.kind === 'global') where.push('b.node_id IS NULL AND b.space_id IS NULL AND b.document_id IS NULL')
      if (filter.kind === 'organization') {
        if (filter.targetId) {
          params.push(filter.targetId)
          where.push(`b.node_id = $${params.length}`)
        } else {
          where.push('b.node_id IS NOT NULL')
        }
      }
      if (filter.kind === 'space') {
        if (filter.targetId) {
          params.push(filter.targetId)
          where.push(`b.space_id = $${params.length}`)
        } else {
          where.push('b.space_id IS NOT NULL')
        }
      }
      if (filter.kind === 'document') {
        if (filter.targetId) {
          params.push(filter.targetId)
          where.push(`b.document_id = $${params.length}`)
        } else {
          where.push('b.document_id IS NOT NULL')
        }
      }
      if (filter.userId) {
        params.push(filter.userId)
        where.push(`b.subject = 'user' AND b.user_id = $${params.length}`)
      }
      if (filter.groupId) {
        params.push(filter.groupId)
        where.push(`b.subject = 'group' AND b.group_id = $${params.length}`)
      }
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
      return fetchBindings(db, reader, whereSql, params)
    },

    async createBinding(actorId, input) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const { rows: [role] } = await client.query<{ id: string; permissions: Permission[] }>(
          'SELECT id, permissions FROM roles WHERE id = $1',
          [input.roleId],
        )
        if (!role) throw new ApiProblem('notFound', { detail: 'Role not found.' })
        const { place, resource } = await resolvePlace(client, input.scope)
        const shapeProblem = bindingShapeProblem(role.permissions, place)
        if (shapeProblem) throw new ApiProblem('invalidInput', { detail: shapeProblem })
        const authProblem = bindingAuthorityProblem(reader.tree, reader.principal, place, resource)
        if (authProblem) throw new ApiProblem('missingCapability', { detail: authProblem })

        const { rows: [inserted] } = await client.query<{ id: string }>(
          `INSERT INTO bindings (${BINDING_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (subject, user_id, group_id, role_id, node_id, reach, space_id, document_id) DO UPDATE
             SET role_id = excluded.role_id
           RETURNING id`,
          bindingValues(input.subject, role.id, input.scope),
        )
        const [view] = await fetchBindings(client, await loadReader(client, actorId), 'WHERE b.id = $1', [inserted.id])
        return view
      })
    },

    async deleteBinding(actorId, bindingId) {
      await withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        const { rows: [row] } = await client.query<{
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
          `SELECT b.node_id AS "nodeId", b.reach,
                  b.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId",
                  b.document_id AS "documentId", d.space_id AS "docSpaceId", dsp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
             FROM bindings b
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
      })
    },

    async listUsers(actorId) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'user.read')
      return fetchUsers(db)
    },

    async createUser(actorId, input) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'user.write')
      const created = await accounts.setPassword({
        username: input.username,
        name: input.name,
        email: input.email ?? null,
        password: input.password || 'ChangeMe123!',
      })
      if (input.orgNodeId) {
        await db.query('UPDATE users SET org_node_id = $2 WHERE id = $1', [created.id, input.orgNodeId])
      }
      const [user] = await fetchUsers(db, created.id)
      return user
    },

    async updateUser(actorId, userId, patch) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'user.write')
      const [existing] = await fetchUsers(db, userId)
      if (!existing) throw new ApiProblem('personNotFound')
      if (patch.name !== undefined || patch.email !== undefined || patch.orgNodeId !== undefined) {
        await db.query(
          `UPDATE users
              SET name = COALESCE($2, name),
                  email = CASE WHEN $3::boolean THEN $4 ELSE email END,
                  org_node_id = COALESCE($5, org_node_id)
            WHERE id = $1`,
          [userId, patch.name?.trim() ?? null, patch.email !== undefined, patch.email ?? null, patch.orgNodeId ?? null],
        )
      }
      if (patch.password) {
        await accounts.setPassword({ userId, username: existing.username, password: patch.password })
      }
      const [updated] = await fetchUsers(db, userId)
      return updated
    },

    async setFullAdmin(actorId, userId, admin) {
      return withAccessLock(db, async client => {
        const reader = await loadReader(client, actorId)
        authorize(reader, 'user.write')
        authorize(reader, 'global-binding.write')
        const rootPlace: Place = { kind: 'organization', nodeId: reader.tree.root.id, reach: 'descendants' }
        const problem = bindingAuthorityProblem(reader.tree, reader.principal, rootPlace)
        if (problem) throw new ApiProblem('missingCapability', { detail: problem })
        if (!admin && actorId === userId) {
          throw new ApiProblem('conflict', { detail: 'You cannot demote yourself.' })
        }
        if (admin) {
          for (const grant of ADMINISTRATOR) {
            await bindSystemRole(client, { type: 'user', id: userId }, grant.role, grant.place)
          }
        } else {
          await client.query(
            `DELETE FROM bindings b
              USING roles r
              WHERE b.role_id = r.id
                AND b.subject = 'user'
                AND b.user_id = $1
                AND r.system = true
                AND r.name = ANY($2::text[])`,
            [userId, ADMINISTRATOR.map(a => a.role)],
          )
        }
        const [updated] = await fetchUsers(client, userId)
        if (!updated) throw new ApiProblem('personNotFound')
        return updated
      })
    },

    async lookupPeople(actorId, query) {
      const reader = await loadReader(db, actorId)
      authorize(reader, 'people.read')
      const pattern = `%${query.trim().toLowerCase()}%`
      const [usersRes, groupsRes] = await Promise.all([
        db.query<{ id: string; name: string; username: string; email: string | null; avatarId: string | null }>(
          `SELECT id, name, username, email, avatar_id AS "avatarId"
             FROM users
            WHERE lower(name) LIKE $1 OR lower(username) LIKE $1 OR lower(COALESCE(email, '')) LIKE $1
            ORDER BY name ASC
            LIMIT 15`,
          [pattern],
        ),
        db.query<{ id: string; name: string; description: string }>(
          `SELECT id, name, description
             FROM groups
            WHERE lower(name) LIKE $1
            ORDER BY name ASC
            LIMIT 10`,
          [pattern],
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
        })),
      ]
    },

    async explainAccess(actorId, { userId, capability, kind, targetId }) {
      const actorReader = await loadReader(db, actorId)
      let target: Target = GLOBAL
      let resource: ResourceContext | undefined
      if (kind === 'organization' && targetId) {
        if (!actorReader.tree.has(targetId)) throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        target = atOrg(targetId)
      } else if (kind === 'space' && targetId) {
        const { rows: [sp] } = await db.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1',
          [targetId],
        )
        if (!sp) throw new ApiProblem('spaceNotFound')
        target = onSpace(sp)
        resource = { ownerId: sp.ownerId }
      } else if (kind === 'document' && targetId) {
        const { rows: [d] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
          'SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId" FROM documents d JOIN spaces sp ON sp.id = d.space_id WHERE d.id = $1',
          [targetId],
        )
        if (!d) throw new ApiProblem('documentNotFound')
        target = onDocument(d)
        resource = { ownerId: d.ownerId }
      }
      const [readCap, readTarget] = bindingCapability(target, 'read')
      authorize(actorReader, readCap, readTarget, resource)

      const subjectPrincipal = await loadPrincipal(db, userId)
      const explained = explainBindings(actorReader.tree, subjectPrincipal, capability, target)
      const hasUnconditional = explained.some(item => item.conditions.length === 0)
      const allowed = explained.length > 0
      const visible = explained.filter(({ binding }) => {
        const placeTarget: Target =
          binding.place.kind === 'global'
            ? GLOBAL
            : binding.place.kind === 'organization'
              ? atOrg(binding.place.nodeId)
              : binding.place.kind === 'space'
                ? { kind: 'space', spaceId: binding.place.spaceId, orgNodeId: binding.place.orgNodeId }
                : { kind: 'document', documentId: binding.place.documentId, spaceId: binding.place.spaceId, orgNodeId: binding.place.orgNodeId }
        const [cap] = bindingCapability(placeTarget, 'read')
        return can(actorReader.tree, actorReader.principal, cap, placeTarget, resource)
      })
      return {
        allowed,
        ...(allowed && !hasUnconditional && { conditional: true }),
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
