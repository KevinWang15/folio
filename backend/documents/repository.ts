import {
  type CreateDocumentRequest,
  type DocumentBreadcrumb,
  type DocumentCapabilities,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentTemplateView,
  type DocumentTreeNode,
  type MoveDocumentRequest,
  type SaveDocumentContentRequest,
  type UpdateDocumentMetaRequest,
} from '#shared/documents.ts'
import { countWords, extractHeadings, markdownText } from '#shared/markdown.ts'
import type { Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { can, onDocument, onSpace } from '../access/policy.ts'
import { docSeenParams, docSeenWhere, docVisibilityOf } from '../access/visibility.ts'
import type { ResolvedShareGrant } from '../shares/repository.ts'

export interface IndexedDocumentRecord {
  id: string
  spaceId: string
  spaceName: string
  orgNodeId: string | null
  ownerId: string
  ownerName: string
  title: string
  headings: string[]
  markdown: string
  trashed: boolean
  updatedAt: string
}

export interface DocumentRepository {
  getTree(userId: string | null, spaceId: string): Promise<DocumentTreeNode[]>
  listHome(userId: string, view: 'recent' | 'favorites' | 'shared' | 'trash' | 'all'): Promise<DocumentSummary[]>
  get(userId: string | null, docId: string, share?: ResolvedShareGrant | null): Promise<DocumentDetail>
  create(userId: string, req: CreateDocumentRequest): Promise<DocumentDetail>
  updateMeta(userId: string, docId: string, req: UpdateDocumentMetaRequest): Promise<DocumentDetail>
  saveContent(userId: string | null, docId: string, req: SaveDocumentContentRequest, share?: ResolvedShareGrant | null): Promise<{ updatedAt: string; wordCount: number; versionCreated: boolean }>
  move(userId: string, docId: string, req: MoveDocumentRequest): Promise<DocumentDetail>
  duplicate(userId: string, docId: string): Promise<DocumentDetail>
  trash(userId: string, docId: string): Promise<void>
  restoreFromTrash(userId: string, docId: string): Promise<DocumentDetail>
  purge(userId: string, docId: string): Promise<void>
  toggleFavorite(userId: string, kind: 'doc' | 'space', targetId: string, favorite: boolean): Promise<void>
  listTemplates(userId: string | null): Promise<DocumentTemplateView[]>
  createTemplate(userId: string, input: { title: string; description?: string; category?: string; icon?: string; markdown: string; spaceId?: string | null }): Promise<DocumentTemplateView>
  recordView(userId: string, docId: string): Promise<void>
  getIndexed(docId: string): Promise<IndexedDocumentRecord | null>
  listAllForIndex(): Promise<IndexedDocumentRecord[]>
  bumpEpoch(docId: string): Promise<number>
}

interface RawDocRow {
  id: string
  spaceId: string
  spaceName: string
  spaceKind: 'wiki' | 'personal'
  orgNodeId: string | null
  parentId: string | null
  sortOrder: number
  title: string
  icon: string | null
  coverUrl: string | null
  docType: 'doc' | 'folder'
  markdown: string
  yjsEpoch: number
  ownerId: string
  ownerName: string
  updatedByName: string | null
  wordCount: number
  isPinned: boolean
  isFavorite: boolean
  trashedAt: Date | null
  createdAt: Date
  updatedAt: Date
  lastViewedAt?: Date | null
}

function capabilitiesFor(
  reader: Awaited<ReturnType<typeof loadReader>>,
  doc: { id: string; spaceId: string; orgNodeId: string | null; ownerId: string },
  share?: ResolvedShareGrant | null,
): DocumentCapabilities {
  const effective = withShareGrant(reader, share, doc)
  const target = onDocument(doc)
  const ctx = { ownerId: doc.ownerId }

  return {
    canRead: can(effective.tree, effective.principal, 'doc.read', target, ctx),
    canComment: can(effective.tree, effective.principal, 'doc.comment', target, ctx),
    canSuggest: can(effective.tree, effective.principal, 'doc.suggest', target, ctx),
    canWrite: can(effective.tree, effective.principal, 'doc.write', target, ctx),
    canDelete: can(effective.tree, effective.principal, 'doc.delete', target, ctx),
    canShare: can(effective.tree, effective.principal, 'doc.share', target, ctx),
    canRestoreVersion: can(effective.tree, effective.principal, 'doc.version.restore', target, ctx),
    canManageAccess: can(effective.tree, effective.principal, 'doc-binding.write', target, ctx),
  }
}

function toSummary(row: RawDocRow): DocumentSummary {
  const plain = markdownText(row.markdown)
  return {
    id: row.id,
    spaceId: row.spaceId,
    spaceName: row.spaceName,
    spaceKind: row.spaceKind,
    parentId: row.parentId,
    title: row.title,
    icon: row.icon,
    docType: row.docType,
    excerpt: plain.length > 180 ? `${plain.slice(0, 179).trimEnd()}…` : plain,
    wordCount: row.wordCount,
    isPinned: row.isPinned,
    isFavorite: row.isFavorite,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    updatedByName: row.updatedByName ?? row.ownerName,
    trashedAt: row.trashedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(row.lastViewedAt && { lastViewedAt: row.lastViewedAt.toISOString() }),
  }
}

export function createDocumentRepository(
  db: Database,
  hooks: {
    onDocChanged?: (docId: string, deleted?: boolean) => void
    onDocEpochBumped?: (docId: string, epoch: number) => void
  } = {},
): DocumentRepository {
  async function loadDocRow(userId: string | null, docId: string, includeTrashed = false): Promise<RawDocRow | undefined> {
    const { rows: [row] } = await db.query<RawDocRow>(
      `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.kind AS "spaceKind",
              sp.org_node_id AS "orgNodeId", d.parent_id AS "parentId", d.sort_order AS "sortOrder",
              d.title, d.icon, d.cover_url AS "coverUrl", d.doc_type AS "docType",
              d.markdown, d.yjs_epoch AS "yjsEpoch", d.owner_id AS "ownerId",
              ou.name AS "ownerName", uu.name AS "updatedByName",
              d.word_count AS "wordCount", d.is_pinned AS "isPinned",
              EXISTS (
                SELECT 1 FROM user_favorites f
                 WHERE f.user_id = $2::uuid AND f.target_kind = 'doc' AND f.target_id = d.id
              ) AS "isFavorite",
              d.trashed_at AS "trashedAt", d.created_at AS "createdAt", d.updated_at AS "updatedAt"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
         JOIN users ou ON ou.id = d.owner_id
         LEFT JOIN users uu ON uu.id = d.updated_by
        WHERE d.id = $1 ${includeTrashed ? '' : 'AND d.trashed_at IS NULL'}`,
      [docId, userId],
    )
    return row
  }

  async function buildBreadcrumbs(spaceId: string, parentId: string | null): Promise<DocumentBreadcrumb[]> {
    const crumbs: DocumentBreadcrumb[] = []
    let cursor = parentId
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor) && crumbs.length < 20) {
      seen.add(cursor)
      const { rows: [p] } = await db.query<{ id: string; parentId: string | null; title: string; icon: string | null }>(
        'SELECT id, parent_id AS "parentId", title, icon FROM documents WHERE id = $1 AND space_id = $2',
        [cursor, spaceId],
      )
      if (!p) break
      crumbs.unshift({ id: p.id, title: p.title, icon: p.icon })
      cursor = p.parentId
    }
    return crumbs
  }

  async function maybeCreateVersionSnapshot(
    docId: string,
    title: string,
    markdown: string,
    wordCount: number,
    userId: string | null,
    options: { force?: boolean; changeSummary?: string } = {},
  ): Promise<boolean> {
    const { rows: [latest] } = await db.query<{ versionNumber: number; markdown: string; title: string; createdAt: Date }>(
      `SELECT version_number AS "versionNumber", markdown, title, created_at AS "createdAt"
         FROM document_versions
        WHERE document_id = $1
        ORDER BY version_number DESC
        LIMIT 1`,
      [docId],
    )
    if (!options.force && latest) {
      const sameContent = latest.markdown === markdown && latest.title === title
      if (sameContent) return false
      const ageMs = Date.now() - latest.createdAt.getTime()
      const deltaChars = Math.abs(markdown.length - latest.markdown.length)
      // Auto-snapshot when >= 5 minutes since last snapshot OR >= 120 chars changed.
      if (ageMs < 5 * 60_000 && deltaChars < 120) return false
    }
    const nextNum = (latest?.versionNumber ?? 0) + 1
    const { rows: [docState] } = await db.query<{ yjsState: Buffer | null }>(
      'SELECT yjs_state AS "yjsState" FROM documents WHERE id = $1',
      [docId],
    )
    await db.query(
      `INSERT INTO document_versions (document_id, version_number, title, markdown, yjs_state, change_summary, word_count, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [docId, nextNum, title, markdown, docState?.yjsState ?? null, options.changeSummary ?? null, wordCount, userId],
    )
    return true
  }

  return {
    async getTree(userId, spaceId) {
      const reader = await loadReader(db, userId)
      const vis = docVisibilityOf(reader)
      const { rows } = await db.query<{
        id: string
        spaceId: string
        parentId: string | null
        sortOrder: number
        title: string
        icon: string | null
        docType: 'doc' | 'folder'
        isPinned: boolean
        updatedAt: Date
      }>(
        `SELECT d.id, d.space_id AS "spaceId", d.parent_id AS "parentId",
                d.sort_order AS "sortOrder", d.title, d.icon, d.doc_type AS "docType",
                d.is_pinned AS "isPinned", d.updated_at AS "updatedAt"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
          WHERE d.space_id = $1
            AND d.trashed_at IS NULL
            AND ${docSeenWhere(2, 'd', 'sp')}
          ORDER BY d.is_pinned DESC, d.sort_order ASC, d.created_at ASC`,
        [spaceId, ...docSeenParams(vis)],
      )

      const byId = new Map<string, DocumentTreeNode>()
      for (const row of rows) {
        byId.set(row.id, {
          id: row.id,
          spaceId: row.spaceId,
          parentId: row.parentId,
          sortOrder: row.sortOrder,
          title: row.title,
          icon: row.icon,
          docType: row.docType,
          isPinned: row.isPinned,
          updatedAt: row.updatedAt.toISOString(),
          children: [],
        })
      }
      const roots: DocumentTreeNode[] = []
      for (const node of byId.values()) {
        if (node.parentId && byId.has(node.parentId)) {
          byId.get(node.parentId)!.children.push(node)
        } else {
          roots.push(node)
        }
      }
      return roots
    },

    async listHome(userId, view) {
      const reader = await loadReader(db, userId)
      if (view === 'favorites') authorize(reader, 'favorite.read')
      const vis = docVisibilityOf(reader)
      const accessWhere = docSeenWhere(2, 'd', 'sp')

      let extraWhere = 'AND d.trashed_at IS NULL'
      let joinExtra = 'LEFT JOIN document_views dv ON dv.document_id = d.id AND dv.user_id = $1'
      let orderBy = 'ORDER BY COALESCE(dv.last_viewed_at, d.updated_at) DESC'

      if (view === 'recent') {
        extraWhere = 'AND d.trashed_at IS NULL'
        orderBy = 'ORDER BY COALESCE(dv.last_viewed_at, d.updated_at) DESC'
      } else if (view === 'favorites') {
        joinExtra = 'JOIN user_favorites uf ON uf.target_kind = \'doc\' AND uf.target_id = d.id AND uf.user_id = $1 LEFT JOIN document_views dv ON dv.document_id = d.id AND dv.user_id = $1'
        orderBy = 'ORDER BY uf.created_at DESC'
      } else if (view === 'shared') {
        extraWhere = 'AND d.trashed_at IS NULL AND d.owner_id <> $1'
        orderBy = 'ORDER BY d.updated_at DESC'
      } else if (view === 'trash') {
        extraWhere = 'AND d.trashed_at IS NOT NULL'
        orderBy = 'ORDER BY d.trashed_at DESC'
      }

      const { rows } = await db.query<RawDocRow>(
        `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.kind AS "spaceKind",
                sp.org_node_id AS "orgNodeId", d.parent_id AS "parentId", d.sort_order AS "sortOrder",
                d.title, d.icon, d.cover_url AS "coverUrl", d.doc_type AS "docType",
                d.markdown, d.yjs_epoch AS "yjsEpoch", d.owner_id AS "ownerId",
                ou.name AS "ownerName", uu.name AS "updatedByName",
                d.word_count AS "wordCount", d.is_pinned AS "isPinned",
                EXISTS (
                  SELECT 1 FROM user_favorites f
                   WHERE f.user_id = $1 AND f.target_kind = 'doc' AND f.target_id = d.id
                ) AS "isFavorite",
                d.trashed_at AS "trashedAt", d.created_at AS "createdAt", d.updated_at AS "updatedAt",
                dv.last_viewed_at AS "lastViewedAt"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
           JOIN users ou ON ou.id = d.owner_id
           LEFT JOIN users uu ON uu.id = d.updated_by
           ${joinExtra}
          WHERE ${accessWhere}
            ${extraWhere}
          ${orderBy}
          LIMIT 80`,
        [userId, ...docSeenParams(vis)],
      )
      return rows.map(toSummary)
    },

    async get(userId, docId, share = null) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, false)
      if (!row) throw new ApiProblem('documentNotFound')
      const caps = capabilitiesFor(reader, row, share)
      if (!caps.canRead) throw new ApiProblem('documentNotFound')

      const [breadcrumbs, countsRes] = await Promise.all([
        buildBreadcrumbs(row.spaceId, row.parentId),
        db.query<{ comments: string; versions: string }>(
          `SELECT
             (SELECT count(*)::text FROM document_comments WHERE document_id = $1 AND status = 'open') AS comments,
             (SELECT count(*)::text FROM document_versions WHERE document_id = $1) AS versions`,
          [docId],
        ),
      ])

      return {
        ...toSummary(row),
        coverUrl: row.coverUrl,
        markdown: row.markdown,
        yjsEpoch: row.yjsEpoch,
        breadcrumbs,
        capabilities: caps,
        openCommentCount: Number(countsRes.rows[0]?.comments ?? 0),
        versionCount: Number(countsRes.rows[0]?.versions ?? 0),
      }
    },

    async create(userId, req) {
      const docId = await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const { rows: [space] } = await client.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1 AND archived_at IS NULL',
          [req.spaceId],
        )
        if (!space) throw new ApiProblem('spaceNotFound')
        authorize(reader, 'doc.create', onSpace(space), { ownerId: space.ownerId })

        let title = req.title?.trim() || 'Untitled'
        let markdown = req.markdown ?? ''
        let icon = req.icon ?? null
        if (req.templateId) {
          authorize(reader, 'template.read')
          const { rows: [tpl] } = await client.query<{
            title: string
            icon: string
            markdown: string
            spaceId: string | null
            spaceOrgNodeId: string | null
            spaceOwnerId: string | null
          }>(
            `SELECT t.title, t.icon, t.markdown, t.space_id AS "spaceId",
                    sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId"
               FROM document_templates t
               LEFT JOIN spaces sp ON sp.id = t.space_id
              WHERE t.id = $1`,
            [req.templateId],
          )
          if (tpl) {
            if (tpl.spaceId) {
              authorize(reader, 'space.read', onSpace({ id: tpl.spaceId, orgNodeId: tpl.spaceOrgNodeId }), { ownerId: tpl.spaceOwnerId })
            }
            if (!req.title) title = tpl.title
            if (!req.markdown) markdown = tpl.markdown
            if (!req.icon) icon = tpl.icon
          }
        }
        if (req.parentId) {
          const { rows: [parent] } = await client.query<{ spaceId: string }>(
            'SELECT space_id AS "spaceId" FROM documents WHERE id = $1 AND trashed_at IS NULL',
            [req.parentId],
          )
          if (!parent || parent.spaceId !== req.spaceId) {
            throw new ApiProblem('invalidInput', { detail: 'Parent document must belong to the same space.' })
          }
        }
        const { rows: [orderRow] } = await client.query<{ nextOrder: number }>(
          'SELECT COALESCE(MAX(sort_order), 0) + 100 AS "nextOrder" FROM documents WHERE space_id = $1 AND parent_id IS NOT DISTINCT FROM $2',
          [req.spaceId, req.parentId ?? null],
        )
        const words = countWords(markdown)
        const { rows: [doc] } = await client.query<{ id: string }>(
          `INSERT INTO documents (space_id, parent_id, sort_order, title, icon, doc_type, markdown, owner_id, created_by, updated_by, word_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, $9)
           RETURNING id`,
          [req.spaceId, req.parentId ?? null, orderRow.nextOrder, title, icon, req.docType ?? 'doc', markdown, userId, words],
        )
        await client.query(
          `INSERT INTO document_versions (document_id, version_number, title, markdown, change_summary, word_count, created_by)
           VALUES ($1, 1, $2, $3, 'Initial version', $4, $5)`,
          [doc.id, title, markdown, words, userId],
        )
        return doc.id
      })
      hooks.onDocChanged?.(docId, false)
      return this.get(userId, docId)
    },

    async updateMeta(userId, docId, req) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, false)
      if (!row) throw new ApiProblem('documentNotFound')
      authorize(reader, 'doc.write', onDocument(row), { ownerId: row.ownerId })
      await db.query(
        `UPDATE documents
            SET title = COALESCE($2, title),
                icon = CASE WHEN $3::boolean THEN $4 ELSE icon END,
                cover_url = CASE WHEN $5::boolean THEN $6 ELSE cover_url END,
                is_pinned = COALESCE($7, is_pinned),
                updated_by = $8,
                updated_at = now()
          WHERE id = $1`,
        [
          docId,
          req.title !== undefined ? (req.title.trim() || 'Untitled') : null,
          req.icon !== undefined,
          req.icon ?? null,
          req.coverUrl !== undefined,
          req.coverUrl ?? null,
          req.isPinned ?? null,
          userId,
        ],
      )
      hooks.onDocChanged?.(docId, false)
      return this.get(userId, docId)
    },

    async saveContent(userId, docId, req, share = null) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, false)
      if (!row) throw new ApiProblem('documentNotFound')
      const effective = withShareGrant(reader, share, row)
      authorize(effective, 'doc.write', onDocument(row), { ownerId: row.ownerId })

      const nextTitle = req.title !== undefined ? (req.title.trim() || 'Untitled') : row.title
      const words = countWords(req.markdown)
      const { rows: [updated] } = await db.query<{ updatedAt: Date }>(
        `UPDATE documents
            SET title = $2,
                markdown = $3,
                word_count = $4,
                updated_by = COALESCE($5, updated_by),
                updated_at = now()
          WHERE id = $1
          RETURNING updated_at AS "updatedAt"`,
        [docId, nextTitle, req.markdown, words, userId],
      )

      const versionCreated = await maybeCreateVersionSnapshot(docId, nextTitle, req.markdown, words, userId, {
        force: Boolean(req.createSnapshot),
        changeSummary: req.changeSummary,
      })

      hooks.onDocChanged?.(docId, false)
      return {
        updatedAt: updated.updatedAt.toISOString(),
        wordCount: words,
        versionCreated,
      }
    },

    async move(userId, docId, req) {
      await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const row = await loadDocRow(userId, docId, false)
        if (!row) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.write', onDocument(row), { ownerId: row.ownerId })

        const targetSpaceId = req.targetSpaceId ?? row.spaceId
        if (targetSpaceId !== row.spaceId) {
          const { rows: [destSpace] } = await client.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
            'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1 AND archived_at IS NULL',
            [targetSpaceId],
          )
          if (!destSpace) throw new ApiProblem('spaceNotFound')
          authorize(reader, 'doc.create', onSpace(destSpace), { ownerId: destSpace.ownerId })
        }

        if (req.targetParentId) {
          if (req.targetParentId === docId) throw new ApiProblem('cycleDetected')
          let cursor: string | null = req.targetParentId
          for (let depth = 0; depth < 64 && cursor; depth++) {
            if (cursor === docId) throw new ApiProblem('cycleDetected')
            const ancRes: { rows: Array<{ parentId: string | null; spaceId: string }> } = await client.query<{ parentId: string | null; spaceId: string }>(
              'SELECT parent_id AS "parentId", space_id AS "spaceId" FROM documents WHERE id = $1 AND trashed_at IS NULL',
              [cursor],
            )
            const anc = ancRes.rows[0]
            if (!anc) throw new ApiProblem('documentNotFound')
            if (depth === 0 && anc.spaceId !== targetSpaceId) {
              throw new ApiProblem('invalidInput', { detail: 'Target parent must be in the target space.' })
            }
            cursor = anc.parentId
          }
        }

        await client.query(
          `UPDATE documents
              SET space_id = $2,
                  parent_id = $3,
                  sort_order = COALESCE($4, sort_order),
                  updated_by = $5,
                  updated_at = now()
            WHERE id = $1`,
          [docId, targetSpaceId, req.targetParentId, req.sortOrder ?? null, userId],
        )

        // If moving across spaces, move descendants too.
        if (targetSpaceId !== row.spaceId) {
          await client.query(
            `WITH RECURSIVE sub AS (
               SELECT id FROM documents WHERE parent_id = $1
               UNION ALL
               SELECT d.id FROM documents d JOIN sub s ON d.parent_id = s.id
             )
             UPDATE documents SET space_id = $2 WHERE id IN (SELECT id FROM sub)`,
            [docId, targetSpaceId],
          )
        }
      })
      hooks.onDocChanged?.(docId, false)
      return this.get(userId, docId)
    },

    async duplicate(userId, docId) {
      const source = await this.get(userId, docId)
      return this.create(userId, {
        spaceId: source.spaceId,
        parentId: source.parentId,
        title: `${source.title} (Copy)`,
        icon: source.icon,
        docType: source.docType,
        markdown: source.markdown,
      })
    },

    async trash(userId, docId) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, false)
      if (!row) throw new ApiProblem('documentNotFound')
      authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
      await db.query(
        'UPDATE documents SET trashed_at = now(), trashed_by = $2, updated_at = now() WHERE id = $1',
        [docId, userId],
      )
      hooks.onDocChanged?.(docId, true)
    },

    async restoreFromTrash(userId, docId) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, true)
      if (!row || !row.trashedAt) throw new ApiProblem('documentNotFound')
      authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
      await db.query(
        'UPDATE documents SET trashed_at = NULL, trashed_by = NULL, updated_at = now() WHERE id = $1',
        [docId],
      )
      hooks.onDocChanged?.(docId, false)
      return this.get(userId, docId)
    },

    async purge(userId, docId) {
      const reader = await loadReader(db, userId)
      const row = await loadDocRow(userId, docId, true)
      if (!row) throw new ApiProblem('documentNotFound')
      authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
      await db.query('DELETE FROM documents WHERE id = $1', [docId])
      hooks.onDocChanged?.(docId, true)
    },

    async toggleFavorite(userId, kind, targetId, favorite) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'favorite.write')
      if (favorite) {
        if (kind === 'doc') {
          const row = await loadDocRow(userId, targetId, false)
          if (!row || !can(reader.tree, reader.principal, 'doc.read', onDocument(row), { ownerId: row.ownerId })) {
            throw new ApiProblem('documentNotFound')
          }
        } else {
          const { rows: [sp] } = await db.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
            'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1 AND archived_at IS NULL',
            [targetId],
          )
          if (!sp || !can(reader.tree, reader.principal, 'space.read', onSpace(sp), { ownerId: sp.ownerId })) {
            throw new ApiProblem('spaceNotFound')
          }
        }
        await db.query(
          'INSERT INTO user_favorites (user_id, target_kind, target_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [userId, kind, targetId],
        )
      } else {
        await db.query(
          'DELETE FROM user_favorites WHERE user_id = $1 AND target_kind = $2 AND target_id = $3',
          [userId, kind, targetId],
        )
      }
    },

    async listTemplates(userId) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'template.read')
      const { rows } = await db.query<{
        id: string
        spaceId: string | null
        spaceOrgNodeId: string | null
        spaceOwnerId: string | null
        title: string
        description: string
        category: string
        icon: string
        markdown: string
        isSystem: boolean
        createdAt: Date
      }>(
        `SELECT t.id, t.space_id AS "spaceId", sp.org_node_id AS "spaceOrgNodeId", sp.owner_id AS "spaceOwnerId",
                t.title, t.description, t.category, t.icon, t.markdown,
                t.is_system AS "isSystem", t.created_at AS "createdAt"
           FROM document_templates t
           LEFT JOIN spaces sp ON sp.id = t.space_id
          ORDER BY t.is_system DESC, t.category ASC, t.title ASC`,
      )
      return rows
        .filter(r =>
          r.spaceId === null
          || can(reader.tree, reader.principal, 'space.read', onSpace({ id: r.spaceId, orgNodeId: r.spaceOrgNodeId }), { ownerId: r.spaceOwnerId }),
        )
        .map(r => ({
          id: r.id,
          spaceId: r.spaceId,
          title: r.title,
          description: r.description,
          category: r.category,
          icon: r.icon,
          markdown: r.markdown,
          isSystem: r.isSystem,
          createdAt: r.createdAt.toISOString(),
        }))
    },

    async createTemplate(userId, input) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'template.write')
      const { rows: [row] } = await db.query<{ id: string; createdAt: Date }>(
        `INSERT INTO document_templates (space_id, title, description, category, icon, markdown, is_system, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, false, $7)
         RETURNING id, created_at AS "createdAt"`,
        [
          input.spaceId ?? null,
          input.title.trim(),
          (input.description ?? '').trim(),
          (input.category ?? 'General').trim() || 'General',
          (input.icon ?? 'file-text').trim() || 'file-text',
          input.markdown,
          userId,
        ],
      )
      return {
        id: row.id,
        spaceId: input.spaceId ?? null,
        title: input.title.trim(),
        description: (input.description ?? '').trim(),
        category: (input.category ?? 'General').trim() || 'General',
        icon: (input.icon ?? 'file-text').trim() || 'file-text',
        markdown: input.markdown,
        isSystem: false,
        createdAt: row.createdAt.toISOString(),
      }
    },

    async recordView(userId, docId) {
      await db.query(
        `INSERT INTO document_views (user_id, document_id, last_viewed_at)
         VALUES ($1, $2, now())
         ON CONFLICT (user_id, document_id) DO UPDATE SET last_viewed_at = now()`,
        [userId, docId],
      )
    },

    async getIndexed(docId) {
      const { rows: [r] } = await db.query<{
        id: string
        spaceId: string
        spaceName: string
        orgNodeId: string | null
        ownerId: string
        ownerName: string
        title: string
        markdown: string
        trashedAt: Date | null
        updatedAt: Date
      }>(
        `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "orgNodeId",
                d.owner_id AS "ownerId", u.name AS "ownerName", d.title, d.markdown,
                d.trashed_at AS "trashedAt", d.updated_at AS "updatedAt"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
           JOIN users u ON u.id = d.owner_id
          WHERE d.id = $1`,
        [docId],
      )
      if (!r) return null
      return {
        id: r.id,
        spaceId: r.spaceId,
        spaceName: r.spaceName,
        orgNodeId: r.orgNodeId,
        ownerId: r.ownerId,
        ownerName: r.ownerName,
        title: r.title,
        headings: extractHeadings(r.markdown).map(h => h.text),
        markdown: r.markdown,
        trashed: r.trashedAt !== null,
        updatedAt: r.updatedAt.toISOString(),
      }
    },

    async listAllForIndex() {
      const { rows } = await db.query<{
        id: string
        spaceId: string
        spaceName: string
        orgNodeId: string | null
        ownerId: string
        ownerName: string
        title: string
        markdown: string
        trashedAt: Date | null
        updatedAt: Date
      }>(
        `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "orgNodeId",
                d.owner_id AS "ownerId", u.name AS "ownerName", d.title, d.markdown,
                d.trashed_at AS "trashedAt", d.updated_at AS "updatedAt"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
           JOIN users u ON u.id = d.owner_id`,
      )
      return rows.map(r => ({
        id: r.id,
        spaceId: r.spaceId,
        spaceName: r.spaceName,
        orgNodeId: r.orgNodeId,
        ownerId: r.ownerId,
        ownerName: r.ownerName,
        title: r.title,
        headings: extractHeadings(r.markdown).map(h => h.text),
        markdown: r.markdown,
        trashed: r.trashedAt !== null,
        updatedAt: r.updatedAt.toISOString(),
      }))
    },

    async bumpEpoch(docId) {
      const { rows: [row] } = await db.query<{ yjsEpoch: number }>(
        'UPDATE documents SET yjs_epoch = yjs_epoch + 1, yjs_state = NULL, updated_at = now() WHERE id = $1 RETURNING yjs_epoch AS "yjsEpoch"',
        [docId],
      )
      const epoch = row?.yjsEpoch ?? 1
      hooks.onDocEpochBumped?.(docId, epoch)
      return epoch
    },
  }
}
