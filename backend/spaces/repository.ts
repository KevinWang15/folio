import { randomBytes } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { slugify } from '#shared/ids.ts'
import type { CreateSpaceRequest, SpaceSummary, UpdateSpaceRequest } from '#shared/spaces.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import type { Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { atOrg, can, onSpace } from '../access/policy.ts'
import { bindSystemRole } from '../access/roles.ts'
import { spaceSeenParams, spaceSeenWhere, spaceVisibilityOf } from '../access/visibility.ts'

export interface SpaceRepository {
  list(userId: string | null): Promise<SpaceSummary[]>
  get(userId: string | null, spaceId: string): Promise<SpaceSummary>
  getPersonal(userId: string): Promise<SpaceSummary>
  create(userId: string, req: CreateSpaceRequest, auditActor?: AuditActor): Promise<SpaceSummary>
  update(userId: string, spaceId: string, req: UpdateSpaceRequest, auditActor?: AuditActor): Promise<SpaceSummary>
  remove(userId: string, spaceId: string, auditActor?: AuditActor): Promise<void>
  listAllForIndex(): Promise<Array<{ id: string; name: string; description: string; kind: 'wiki' | 'personal'; orgNodeId: string | null; ownerId: string | null; orgPath: string[]; updatedAt: string }>>
}

export function createSpaceRepository(
  db: Database,
  onChanged?: (spaceId: string, options?: { deleted?: boolean; cascade?: boolean }) => void,
  hooks: {
    attachmentsDir?: string
    deleteAttachmentObject?: (storageKey: string) => Promise<void>
    onDocsEvicted?: (docIds: string[], reason: string) => void
  } = {},
): SpaceRepository {
  async function loadSpaces(userId: string | null, singleId?: string): Promise<SpaceSummary[]> {
    const reader = await loadReader(db, userId)
    const vis = spaceVisibilityOf(reader)
    const { rows } = await db.query<{
      id: string
      slug: string
      name: string
      description: string
      icon: string
      kind: 'wiki' | 'personal'
      orgNodeId: string | null
      ownerId: string | null
      ownerName: string | null
      docCount: string
      isFavorite: boolean
      createdAt: Date
      updatedAt: Date
    }>(
      `SELECT sp.id, sp.slug, sp.name, sp.description, sp.icon, sp.kind,
              sp.org_node_id AS "orgNodeId", sp.owner_id AS "ownerId",
              u.name AS "ownerName",
              (SELECT count(*)::text FROM documents d WHERE d.space_id = sp.id AND d.trashed_at IS NULL) AS "docCount",
              EXISTS (
                SELECT 1 FROM user_favorites f
                 WHERE f.user_id = $1::uuid AND f.target_kind = 'space' AND f.target_id = sp.id
              ) AS "isFavorite",
              sp.created_at AS "createdAt", sp.updated_at AS "updatedAt"
         FROM spaces sp
         LEFT JOIN users u ON u.id = sp.owner_id
        WHERE sp.archived_at IS NULL
          ${singleId ? 'AND sp.id = $7' : ''}
          AND ${spaceSeenWhere(2, 'sp')}
        ORDER BY (sp.kind = 'personal') DESC, sp.name ASC`,
      singleId
        ? [userId, ...spaceSeenParams(vis), singleId]
        : [userId, ...spaceSeenParams(vis)],
    )

    return rows.map(row => {
      const target = onSpace({ id: row.id, orgNodeId: row.orgNodeId })
      const ctx = { ownerId: row.ownerId }
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        icon: row.icon,
        kind: row.kind,
        orgNodeId: row.orgNodeId,
        orgPath: row.orgNodeId ? reader.tree.pathNames(row.orgNodeId) : ['Personal'],
        ownerId: row.ownerId,
        ownerName: row.ownerName,
        docCount: Number(row.docCount),
        isFavorite: row.isFavorite,
        canWrite: can(reader.tree, reader.principal, 'space.write', target, ctx),
        canCreateDoc: can(reader.tree, reader.principal, 'doc.create', target, ctx),
        canManageAccess: can(reader.tree, reader.principal, 'space-binding.write', target, ctx),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }
    })
  }

  return {
    list(userId) {
      return loadSpaces(userId)
    },

    async get(userId, spaceId) {
      const [space] = await loadSpaces(userId, spaceId)
      if (!space) throw new ApiProblem('spaceNotFound')
      return space
    },

    async getPersonal(userId) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'personal-space.manage')
      const { rows: [existing] } = await db.query<{ id: string }>(
        "SELECT id FROM spaces WHERE kind = 'personal' AND owner_id = $1",
        [userId],
      )
      if (existing) return this.get(userId, existing.id)
      const createdId = await transaction(db, async client => {
        const { rows: [user] } = await client.query<{ username: string }>('SELECT username FROM users WHERE id = $1', [userId])
        const slug = `personal-${userId}`
        const { rows: [sp] } = await client.query<{ id: string }>(
          `INSERT INTO spaces (slug, name, description, icon, kind, owner_id, created_by)
           VALUES ($1, 'My Space', $2, 'folder', 'personal', $3, $3)
           ON CONFLICT (owner_id) WHERE kind = 'personal' DO UPDATE SET updated_at = now()
           RETURNING id`,
          [slug, `Private workspace for ${user?.username ?? 'user'}`, userId],
        )
        await bindSystemRole(client, { type: 'user', id: userId }, 'SpaceAdmin', { kind: 'space', spaceId: sp.id })
        await bindSystemRole(client, { type: 'user', id: userId }, 'DocManager', { kind: 'space', spaceId: sp.id })
        return sp.id
      })
      onChanged?.(createdId, { deleted: false, cascade: false })
      return this.get(userId, createdId)
    },

    async create(userId, req, auditActor) {
      const spaceId = await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        if (!reader.tree.has(req.orgNodeId)) throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        authorize(reader, 'space.create', atOrg(req.orgNodeId))
        const rawBase = req.slug?.trim() ? slugify(req.slug) : slugify(req.name)
        const baseSlug = rawBase.startsWith('personal-') ? `wiki-${rawBase}` : rawBase
        let sp: { id: string } | undefined
        for (let attempt = 0; attempt < 8; attempt++) {
          const candidate = attempt === 0
            ? baseSlug
            : `${baseSlug.slice(0, 52)}-${randomBytes(3).toString('hex')}`
          await client.query('SAVEPOINT space_slug')
          try {
            const res = await client.query<{ id: string }>(
              `INSERT INTO spaces (slug, name, description, icon, kind, org_node_id, created_by)
               VALUES ($1, $2, $3, $4, 'wiki', $5, $6)
               RETURNING id`,
              [candidate, req.name.trim(), (req.description ?? '').trim(), req.icon?.trim() || 'book-open', req.orgNodeId, userId],
            )
            await client.query('RELEASE SAVEPOINT space_slug')
            sp = res.rows[0]
            break
          } catch (err: unknown) {
            await client.query('ROLLBACK TO SAVEPOINT space_slug')
            if ((err as { code?: string })?.code !== '23505') throw err
          }
        }
        if (!sp) throw new ApiProblem('conflict', { detail: 'Could not allocate a unique space slug.' })
        await bindSystemRole(client, { type: 'user', id: userId }, 'SpaceAdmin', { kind: 'space', spaceId: sp.id })
        await bindSystemRole(client, { type: 'user', id: userId }, 'DocManager', { kind: 'space', spaceId: sp.id })
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'space.create',
          targetType: 'Space',
          targetId: sp.id,
          after: { name: req.name.trim(), orgNodeId: req.orgNodeId },
        })
        return sp.id
      })
      onChanged?.(spaceId, { deleted: false, cascade: false })
      return this.get(userId, spaceId)
    },

    async update(userId, spaceId, req, auditActor) {
      let nameChanged = false
      await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const { rows: [existing] } = await client.query<{ id: string; name: string; description: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, name, description, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1 AND archived_at IS NULL',
          [spaceId],
        )
        if (!existing) throw new ApiProblem('spaceNotFound')
        authorize(reader, 'space.write', onSpace(existing), { ownerId: existing.ownerId })
        nameChanged = req.name !== undefined && req.name.trim() !== existing.name
        await client.query(
          `UPDATE spaces
              SET name = COALESCE($2, name),
                  description = COALESCE($3, description),
                  icon = COALESCE($4, icon),
                  updated_at = now()
            WHERE id = $1`,
          [spaceId, req.name?.trim() ?? null, req.description?.trim() ?? null, req.icon?.trim() ?? null],
        )
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'space.update',
          targetType: 'Space',
          targetId: spaceId,
          before: { name: existing.name, description: existing.description },
          after: { name: req.name?.trim() ?? existing.name, description: req.description?.trim() ?? existing.description },
        })
      })
      onChanged?.(spaceId, { deleted: false, cascade: nameChanged })
      return this.get(userId, spaceId)
    },

    async remove(userId, spaceId, auditActor) {
      const { docIds, storageKeys } = await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const { rows: [existing] } = await client.query<{ id: string; name: string; kind: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, name, kind, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1',
          [spaceId],
        )
        if (!existing) throw new ApiProblem('spaceNotFound')
        if (existing.kind === 'personal') throw new ApiProblem('forbidden', { detail: 'Personal space cannot be deleted.' })
        authorize(reader, 'space.delete', onSpace(existing), { ownerId: existing.ownerId })
        const docsRes = await client.query<{ id: string }>('SELECT id FROM documents WHERE space_id = $1', [spaceId])
        const docIds = docsRes.rows.map(r => r.id)
        const filesRes = docIds.length > 0
          ? await client.query<{ storageKey: string }>(
              'SELECT storage_key AS "storageKey" FROM attachments WHERE document_id = ANY($1::uuid[])',
              [docIds],
            )
          : { rows: [] as Array<{ storageKey: string }> }
        await client.query("DELETE FROM user_favorites WHERE target_kind = 'space' AND target_id = $1", [spaceId])
        if (docIds.length > 0) {
          await client.query("DELETE FROM user_favorites WHERE target_kind = 'doc' AND target_id = ANY($1::uuid[])", [docIds])
        }
        await client.query('DELETE FROM spaces WHERE id = $1', [spaceId])
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'space.delete',
          targetType: 'Space',
          targetId: spaceId,
          before: { name: existing.name, orgNodeId: existing.orgNodeId },
        })
        return { docIds, storageKeys: filesRes.rows.map(r => r.storageKey) }
      })
      if (docIds.length > 0) hooks.onDocsEvicted?.(docIds, 'Space deleted')
      if (hooks.deleteAttachmentObject) {
        for (const key of storageKeys) {
          await hooks.deleteAttachmentObject(key).catch(() => undefined)
        }
      } else if (hooks.attachmentsDir) {
        for (const key of storageKeys) {
          await unlink(join(hooks.attachmentsDir, key)).catch(() => undefined)
        }
      }
      onChanged?.(spaceId, { deleted: true })
    },

    async listAllForIndex() {
      const reader = await loadReader(db, null)
      const { rows } = await db.query<{
        id: string
        name: string
        description: string
        kind: 'wiki' | 'personal'
        orgNodeId: string | null
        ownerId: string | null
        updatedAt: Date
      }>(
        `SELECT id, name, description, kind, org_node_id AS "orgNodeId", owner_id AS "ownerId", updated_at AS "updatedAt"
           FROM spaces WHERE archived_at IS NULL`,
      )
      return rows.map(r => ({
        ...r,
        orgPath: r.orgNodeId ? reader.tree.pathNames(r.orgNodeId) : ['Personal'],
        updatedAt: r.updatedAt.toISOString(),
      }))
    },
  }
}
