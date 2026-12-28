import type { DriveQuery, DriveResult, DriveView, HomeCounts } from '#shared/drive.ts'
import {
  type CreateDocumentRequest,
  type DocumentBreadcrumb,
  type DocumentActionCapabilities,
  type DocumentCapabilities,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentTemplateView,
  type SidebarPin,
  type DocumentTreeNode,
  type MoveDocumentRequest,
  type SaveDocumentContentRequest,
  type UpdateDocumentMetaRequest,
} from '#shared/documents.ts'
import { countWords, extractHeadings, markdownText } from '#shared/markdown.ts'
import { ofScope } from '#shared/capabilities.ts'
import { inheritedAudience } from '../access/documentScope.ts'
import { withAccessLock } from '../access/lock.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import type { Client, Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader, type Reader, withShareGrant } from '../access/load.ts'
import { can, canCreateDocument, grantingBindings, onDocument, onSpace } from '../access/policy.ts'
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

export interface DocumentChangeEvent {
  docIds: string[]
  deleted?: boolean
  includeComments?: boolean
}

export interface RoomSnapshot {
  epoch: number
  state: Buffer
  // Only authenticated or link-authorized writers can advance canonical text.
  content: { markdown: string; authorId: string | null } | null
}

export interface DocumentRepository {
  saveRoom(docId: string, snapshot: RoomSnapshot): Promise<boolean>
  getTree(userId: string | null, spaceId: string): Promise<DocumentTreeNode[]>
  listHome(userId: string, view: DriveView | 'all', query: DriveQuery): Promise<DriveResult>
  get(userId: string | null, docId: string, share?: ResolvedShareGrant | null): Promise<DocumentDetail>
  create(userId: string, req: CreateDocumentRequest, auditActor?: AuditActor): Promise<DocumentDetail>
  updateMeta(userId: string | null, docId: string, req: UpdateDocumentMetaRequest, share?: ResolvedShareGrant | null, auditActor?: AuditActor): Promise<DocumentDetail>
  saveContent(userId: string | null, docId: string, req: SaveDocumentContentRequest, share?: ResolvedShareGrant | null): Promise<{ updatedAt: string; wordCount: number; versionCreated: boolean; yjsEpoch?: number }>
  move(userId: string, docId: string, req: MoveDocumentRequest, auditActor?: AuditActor): Promise<DocumentDetail>
  duplicate(userId: string, docId: string, auditActor?: AuditActor): Promise<DocumentDetail>
  trash(userId: string, docId: string, auditActor?: AuditActor): Promise<void>
  restoreFromTrash(userId: string, docId: string, auditActor?: AuditActor): Promise<DocumentDetail>
  purge(userId: string, docId: string, auditActor?: AuditActor): Promise<void>
  listSidebarPins(userId: string): Promise<SidebarPin[]>
  setSidebarPin(userId: string, documentId: string, pinned: boolean): Promise<void>
  toggleFavorite(userId: string, kind: 'doc' | 'space', targetId: string, favorite: boolean): Promise<void>
  listTemplates(userId: string | null): Promise<DocumentTemplateView[]>
  createTemplate(userId: string, input: { title: string; description?: string; category?: string; icon?: string; markdown: string; spaceId?: string | null }): Promise<DocumentTemplateView>
  recordView(userId: string, docId: string): Promise<void>
  getIndexed(docId: string): Promise<IndexedDocumentRecord | null>
  listAllForIndex(): Promise<IndexedDocumentRecord[]>
  listForSpaceIndex(spaceId: string): Promise<IndexedDocumentRecord[]>
  bumpEpoch(docId: string): Promise<number>
}

interface RawDocRow {
  id: string
  spaceId: string
  spaceName: string
  spaceKind: 'wiki' | 'personal'
  spaceOwnerId: string | null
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

function validateCoverUrl(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/api/attachments/') && !trimmed.startsWith('//')) return trimmed
  try {
    const u = new URL(trimmed)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
  } catch {
    // invalid URL
  }
  throw new ApiProblem('invalidInput', { detail: 'Cover URL must be an http(s) URL or an attachment path.' })
}

type ActionRow = Pick<RawDocRow, 'id' | 'spaceId' | 'spaceOwnerId' | 'orgNodeId' | 'ownerId' | 'parentId'>

// parentId must already be filtered for this reader. Duplicate creates a
// sibling of the visible page, or a root page when the parent is hidden.
function actionsFor({ tree, principal }: Reader, doc: ActionRow): DocumentActionCapabilities {
  const target = onDocument(doc)
  const ctx = { ownerId: doc.ownerId }
  const space = { id: doc.spaceId, orgNodeId: doc.orgNodeId, ownerId: doc.spaceOwnerId }
  return {
    canWrite: can(tree, principal, 'doc.write', target, ctx),
    canDelete: can(tree, principal, 'doc.delete', target, ctx),
    canShare: can(tree, principal, 'doc.share', target, ctx),
    canManageAccess: can(tree, principal, 'doc-binding.write', target, ctx),
    canCreateChild: canCreateDocument(tree, principal, space, doc.id),
    canDuplicate: canCreateDocument(tree, principal, space, doc.parentId),
  }
}

function capabilitiesFor(reader: Reader, doc: ActionRow): DocumentCapabilities {
  const { tree, principal } = reader
  const target = onDocument(doc)
  const ctx = { ownerId: doc.ownerId }
  const canReview = can(tree, principal, 'doc.review', target, ctx)
  return {
    ...actionsFor(reader, doc),
    canReview,
    canRead: can(tree, principal, 'doc.read', target, ctx),
    canComment: canReview && can(tree, principal, 'doc.comment', target, ctx),
    canSuggest: canReview && can(tree, principal, 'doc.suggest', target, ctx),
    canRestoreVersion: canReview && can(tree, principal, 'doc.version.restore', target, ctx),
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

// Both pagination and tab totals use these predicates. Ownership narrows a
// readable list and never grants access by itself.
const ownedByMe = 'd.owner_id = $1'

function drivePredicate(reader: Reader, view: DriveView | 'all', params: unknown[]) {
  // $1 and $2 are the caller and search. The full read scope starts at $3
  // and is also used to check the parent and bound the aggregate query.
  if (view === 'all') return docSeenWhere(3)
  if (view === 'favorites') return `${docSeenWhere(3)} AND uf.created_at IS NOT NULL`
  let access = reader
  if (view === 'recent' || view === 'shared') {
    // Publications alone don't put a page in the user's drive.
    const bindings = reader.principal.bindings.filter(b =>
      b.via.type !== 'anyone' && (view !== 'shared' || b.place.kind === 'document'),
    )
    access = { ...reader, principal: { ...reader.principal, bindings } }
  }
  const seen = docSeenWhere(params.length + 1)
  params.push(...docSeenParams(docVisibilityOf(access, view === 'trash' ? 'doc.delete' : 'doc.read')))
  if (view === 'shared') return `${seen} AND d.owner_id <> $1`
  return seen
}

async function readDrive(
  client: Client, userId: string, view: DriveView | 'all',
  { counts, q = '', owner, sort, offset = 0, limit = 80 }: DriveQuery,
): Promise<DriveResult> {
  const reader = await loadReader(client, userId, view === 'trash' ? 'includeTrash' : 'live')
  if (view === 'favorites') authorize(reader, 'favorite.read')

  // A readable parent may be outside the selected view or its limit.
  const params: unknown[] = [userId, q.trim(), ...docSeenParams(docVisibilityOf(reader))]
  const source = `FROM documents d
       JOIN spaces sp ON sp.id = d.space_id
       JOIN users ou ON ou.id = d.owner_id
       LEFT JOIN documents parent ON parent.id = d.parent_id AND parent.space_id = d.space_id
            AND parent.trashed_at IS NULL AND ${docSeenWhere(3, 'parent')}
       LEFT JOIN user_favorites uf ON uf.target_kind = 'doc' AND uf.target_id = d.id AND uf.user_id = $1`
  const matches = `d.trashed_at IS ${view === 'trash' ? 'NOT NULL' : 'NULL'}
        AND ($2 = '' OR strpos(lower(concat_ws(' ', d.title, sp.name, parent.title, ou.name, ou.username)), lower($2)) > 0)`

  let homeCounts: HomeCounts | undefined
  if (counts === 'home') {
    const totals = [...params]
    const recent = drivePredicate(reader, 'recent', totals)
    const shared = drivePredicate(reader, 'shared', totals)
    const favorites = can(reader.tree, reader.principal, 'favorite.read')
      ? drivePredicate(reader, 'favorites', totals) : null
    const { rows } = await client.query<HomeCounts>(
      `SELECT count(*) FILTER (WHERE ${recent})::int AS recent,
              count(*) FILTER (WHERE ${recent} AND ${ownedByMe})::int AS owned,
              count(*) FILTER (WHERE ${shared})::int AS shared
              ${favorites ? `, count(*) FILTER (WHERE ${favorites})::int AS favorites` : ''}
         ${source}
        WHERE ${docSeenWhere(3)} AND ${matches}`,
      totals,
    )
    homeCounts = rows[0]
  }

  const predicate = drivePredicate(reader, view, params)
  const time = view === 'trash' ? 'd.trashed_at'
    : view === 'favorites' ? 'uf.created_at'
    : view === 'recent' ? 'COALESCE(dv.last_viewed_at, d.updated_at)' : 'd.updated_at'
  const order = sort === 'title' ? 'lower(d.title) ASC'
    : sort === 'updated' ? 'd.updated_at DESC'
    : sort === 'oldest' ? time + ' ASC' : time + ' DESC'
  const { rows } = await client.query<RawDocRow & {
    parentTitle: string | null
    needsParentRestore: boolean
    favoritedAt: Date | null
  }>(
    `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.kind AS "spaceKind",
            sp.org_node_id AS "orgNodeId", parent.id AS "parentId", d.sort_order AS "sortOrder",
            d.title, d.icon, d.cover_url AS "coverUrl", d.doc_type AS "docType",
            ${view === 'trash' ? "''" : 'd.markdown'} AS markdown, d.owner_id AS "ownerId",
            ou.name AS "ownerName", uu.name AS "updatedByName",
            d.word_count AS "wordCount", d.is_pinned AS "isPinned",
            uf.created_at IS NOT NULL AS "isFavorite", uf.created_at AS "favoritedAt",
            d.trashed_at AS "trashedAt", d.created_at AS "createdAt", d.updated_at AS "updatedAt",
            dv.last_viewed_at AS "lastViewedAt", parent.title AS "parentTitle",
            sp.owner_id AS "spaceOwnerId",
            EXISTS (SELECT 1 FROM documents p WHERE p.id = d.parent_id AND p.trashed_at IS NOT NULL) AS "needsParentRestore"
       ${source}
       LEFT JOIN users uu ON uu.id = d.updated_by
       LEFT JOIN document_views dv ON dv.document_id = d.id AND dv.user_id = $1
      WHERE ${matches} AND ${predicate}
        ${owner === 'others' ? 'AND d.owner_id <> $1' : ''}
        ${owner === 'mine' ? `AND ${ownedByMe}` : ''}
      ORDER BY ${order}, d.id
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit + 1, offset],
  )
  const documents = rows.slice(0, limit).map((row): DriveResult['documents'][number] => {
    const grants = grantingBindings(reader.tree, reader.principal, view === 'trash' ? 'doc.delete' : 'doc.read',
      onDocument(row), { ownerId: row.ownerId }).filter(b => b.via.type !== 'anyone')
    const accessSource = grants.some(b => b.place.kind === 'document' && b.place.documentId === row.id) ? 'direct'
      : grants.some(b => b.place.kind === 'document') ? 'parent'
      : !grants.length ? 'public'
      : row.spaceKind === 'personal' && row.spaceOwnerId === userId ? 'personal' : 'workspace'
    return {
      ...toSummary(row), parentTitle: row.parentTitle, needsParentRestore: view === 'trash' && row.needsParentRestore,
      capabilities: capabilitiesFor(reader, row), accessSource, favoritedAt: row.favoritedAt?.toISOString(),
    }
  })
  return { homeCounts, documents, hasMore: rows.length > limit }
}

export function createDocumentRepository(
  db: Database,
  hooks: {
    deleteAttachmentObject?: (storageKey: string) => Promise<void>
    onDocsChanged?: (event: DocumentChangeEvent) => void
    onTitleChanged?: (docId: string, title: string) => void
    onDocEpochBumped?: (docId: string, epoch: number) => void
    onDocsEvicted?: (docIds: string[], reason: string) => void
  } = {},
): DocumentRepository {
  async function loadDocRow(userId: string | null, docId: string, includeTrashed = false, client: Client = db): Promise<RawDocRow | undefined> {
    const { rows: [row] } = await client.query<RawDocRow>(
      `SELECT d.id, d.space_id AS "spaceId", sp.name AS "spaceName", sp.kind AS "spaceKind",
              sp.org_node_id AS "orgNodeId", sp.owner_id AS "spaceOwnerId", d.parent_id AS "parentId", d.sort_order AS "sortOrder",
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

  /** Single recursive CTE query filtered through policy.ts so private ancestor titles never leak. */
  async function buildBreadcrumbs(
    client: Client,
    reader: Awaited<ReturnType<typeof loadReader>>,
    spaceId: string,
    parentId: string | null,
    share: ResolvedShareGrant | null = null,
  ): Promise<DocumentBreadcrumb[]> {
    if (!parentId) return []
    const { rows } = await client.query<{
      id: string
      title: string
      icon: string | null
      spaceId: string
      orgNodeId: string | null
      ownerId: string
      depth: number
    }>(
      `WITH RECURSIVE anc AS (
         SELECT id, parent_id, title, icon, space_id, owner_id, 1 AS depth, ARRAY[id] AS seen
           FROM documents
          WHERE id = $1 AND space_id = $2 AND trashed_at IS NULL
         UNION ALL
         SELECT d.id, d.parent_id, d.title, d.icon, d.space_id, d.owner_id, a.depth + 1, a.seen || d.id
           FROM documents d
           JOIN anc a ON d.id = a.parent_id
          WHERE d.space_id = $2 AND d.trashed_at IS NULL AND a.depth < 20 AND NOT (d.id = ANY(a.seen))
       )
       SELECT a.id, a.title, a.icon, a.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", a.owner_id AS "ownerId", a.depth
         FROM anc a
         JOIN spaces sp ON sp.id = a.space_id
        ORDER BY a.depth DESC`,
      [parentId, spaceId],
    )
    return rows
      .filter(r => {
        const effective = withShareGrant(reader, share, r)
        return can(effective.tree, effective.principal, 'doc.read', onDocument(r), { ownerId: r.ownerId })
      })
      .map(r => ({ id: r.id, title: r.title, icon: r.icon }))
  }

  async function maybeCreateVersionSnapshotLocked(
    client: Client,
    docId: string,
    title: string,
    markdown: string,
    yjsState: Buffer | null,
    wordCount: number,
    userId: string | null,
    options: { force?: boolean; changeSummary?: string } = {},
  ): Promise<boolean> {
    const { rows: [latest] } = await client.query<{ versionNumber: number; markdown: string; title: string; createdAt: Date }>(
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
      if (ageMs < 5 * 60_000 && deltaChars < 120) return false
    }
    const nextNum = (latest?.versionNumber ?? 0) + 1
    await client.query(
      `INSERT INTO document_versions (document_id, version_number, title, markdown, yjs_state, change_summary, word_count, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [docId, nextNum, title, markdown, yjsState, options.changeSummary ?? null, wordCount, userId],
    )
    return true
  }

  // Creation and restoration must authorize the resulting hierarchy and
  // assemble the response under the same transaction lock as the write.
  async function readDetail(
    client: Client, userId: string | null, docId: string, purpose: 'lookup' | 'mutation',
    share: ResolvedShareGrant | null = null,
  ): Promise<DocumentDetail> {
    const reader = await loadReader(client, userId)
    const row = await loadDocRow(userId, docId, false, client)
    if (!row) throw new ApiProblem('documentNotFound')
    const effective = withShareGrant(reader, share, row)
    if (!can(effective.tree, effective.principal, 'doc.read', onDocument(row), { ownerId: row.ownerId })) {
      if (purpose === 'mutation') throw new ApiProblem('missingCapability', { detail: 'You need doc.read on the resulting page.' })
      throw new ApiProblem('documentNotFound')
    }

    const [breadcrumbs, countsRes] = await Promise.all([
      buildBreadcrumbs(client, reader, row.spaceId, row.parentId, share),
      client.query<{ comments: string; versions: string }>(
        `SELECT
           (SELECT count(*)::text FROM document_comments WHERE document_id = $1 AND status = 'open') AS comments,
           (SELECT count(*)::text FROM document_versions WHERE document_id = $1) AS versions`,
        [docId],
      ),
    ])

    const parentId = breadcrumbs.some(p => p.id === row.parentId) ? row.parentId : null
    const caps = capabilitiesFor(effective, { ...row, parentId })
    return {
      ...toSummary(row),
      parentId,
      coverUrl: row.coverUrl,
      markdown: row.markdown,
      yjsEpoch: row.yjsEpoch,
      breadcrumbs,
      capabilities: caps,
      openCommentCount: caps.canReview ? Number(countsRes.rows[0]?.comments ?? 0) : 0,
      versionCount: caps.canReview ? Number(countsRes.rows[0]?.versions ?? 0) : 0,
    }
  }

  // Only account access counts for a personal shortcut. A temporary link cannot grant it.
  async function requireReadableShortcut(reader: Reader, documentId: string) {
    const result = await db.query(
      `SELECT 1 FROM documents d JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL AND sp.archived_at IS NULL AND ${docSeenWhere(2)}`,
      [documentId, ...docSeenParams(docVisibilityOf(reader))],
    )
    if (!result.rowCount) throw new ApiProblem('documentNotFound')
  }

  return {
    async getTree(userId, spaceId) {
      const reader = await loadReader(db, userId)
      const vis = docVisibilityOf(reader)
      const { rows } = await db.query<ActionRow & {
        isFavorite: boolean
        sortOrder: number
        title: string
        icon: string | null
        docType: 'doc' | 'folder'
        isPinned: boolean
        updatedAt: Date
      }>(
        `SELECT d.id, d.space_id AS "spaceId", d.parent_id AS "parentId",
                sp.org_node_id AS "orgNodeId", sp.owner_id AS "spaceOwnerId", d.owner_id AS "ownerId",
                d.sort_order AS "sortOrder", d.title, d.icon, d.doc_type AS "docType",
                d.is_pinned AS "isPinned", d.updated_at AS "updatedAt",
                EXISTS (SELECT 1 FROM user_favorites f
                         WHERE f.user_id = $2 AND f.target_kind = 'doc' AND f.target_id = d.id) AS "isFavorite"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
          WHERE d.space_id = $1
            AND d.trashed_at IS NULL
            AND ${docSeenWhere(3, 'd', 'sp')}
          ORDER BY d.is_pinned DESC, d.sort_order ASC, d.created_at ASC`,
        [spaceId, userId, ...docSeenParams(vis)],
      )

      const visible = new Set(rows.map(row => row.id))
      const byId = new Map<string, DocumentTreeNode>()
      for (const row of rows) {
        const parentId = row.parentId && visible.has(row.parentId) ? row.parentId : null
        byId.set(row.id, {
          id: row.id, spaceId, parentId,
          sortOrder: row.sortOrder, title: row.title, icon: row.icon, docType: row.docType,
          isPinned: row.isPinned, isFavorite: row.isFavorite, updatedAt: row.updatedAt.toISOString(),
          capabilities: actionsFor(reader, { ...row, parentId }),
          children: [],
        })
      }
      const roots: DocumentTreeNode[] = []
      for (const node of byId.values()) {
        const parent = node.parentId && byId.get(node.parentId)
        if (parent) parent.children.push(node)
        else roots.push(node)
      }
      return roots
    },

    listHome(userId, view, query) {
      if (!query.counts) return readDrive(db, userId, view, query)
      // Resolve grants, totals and the selected page in the same snapshot.
      return transaction(db, async client => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return readDrive(client, userId, view, query)
      })
    },

    get(userId, docId, share) {
      return readDetail(db, userId, docId, 'lookup', share)
    },

    async create(userId, req, auditActor) {
      const created = await withAccessLock(db, async client => {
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
          const { rows: [parent] } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
            `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
               FROM documents d
               JOIN spaces sp ON sp.id = d.space_id
              WHERE d.id = $1 AND d.trashed_at IS NULL`,
            [req.parentId],
          )
          if (!parent || !can(reader.tree, reader.principal, 'doc.read', onDocument(parent), { ownerId: parent.ownerId })) {
            throw new ApiProblem('documentNotFound')
          }
          if (parent.spaceId !== req.spaceId) {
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
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.create',
          targetType: 'Document',
          targetId: doc.id,
          after: { spaceId: req.spaceId, title, docType: req.docType ?? 'doc' },
        })
        return readDetail(client, userId, doc.id, 'mutation')
      })
      hooks.onDocsChanged?.({ docIds: [created.id] })
      return created
    },

    async updateMeta(userId, docId, req, share = null, auditActor) {
      const safeCoverUrl = validateCoverUrl(req.coverUrl)
      await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const row = await loadDocRow(userId, docId, false, client)
        if (!row) throw new ApiProblem('documentNotFound')
        const effective = withShareGrant(reader, share, row)
        authorize(effective, 'doc.read', onDocument(row), { ownerId: row.ownerId })
        authorize(effective, 'doc.write', onDocument(row), { ownerId: row.ownerId })

        await client.query(
          `UPDATE documents
              SET title = COALESCE($2, title),
                  icon = CASE WHEN $3::boolean THEN $4 ELSE icon END,
                  cover_url = CASE WHEN $5::boolean THEN $6 ELSE cover_url END,
                  is_pinned = COALESCE($7, is_pinned),
                  updated_by = COALESCE($8, updated_by),
                  updated_at = now()
            WHERE id = $1`,
          [
            docId,
            req.title !== undefined ? (req.title.trim() || 'Untitled') : null,
            req.icon !== undefined,
            req.icon ?? null,
            req.coverUrl !== undefined,
            safeCoverUrl ?? null,
            req.isPinned ?? null,
            userId,
          ],
        )
        await writeAudit(client, auditActor ?? (userId ? { type: 'user', userId } : { type: 'anonymous' }), {
          action: 'document.update',
          targetType: 'Document',
          targetId: docId,
          before: { title: row.title, isPinned: row.isPinned },
          after: { title: req.title !== undefined ? (req.title.trim() || 'Untitled') : row.title, isPinned: req.isPinned ?? row.isPinned },
        })
      })
      if (req.title !== undefined) hooks.onTitleChanged?.(docId, req.title.trim() || 'Untitled')
      hooks.onDocsChanged?.({ docIds: [docId], includeComments: req.title !== undefined })
      return this.get(userId, docId, share)
    },

    // The hub validates each operation at admission. Persist a single merged
    // revision, never a client-supplied text snapshot or a stale client title.
    async saveRoom(docId, { epoch, state, content }) {
      const result = await transaction(db, async client => {
        const { rows: [row] } = await client.query<{ markdown: string; title: string }>(
          `SELECT markdown, title FROM documents
            WHERE id = $1 AND yjs_epoch = $2 AND trashed_at IS NULL FOR UPDATE`,
          [docId, epoch],
        )
        if (!row) return 'stale'
        if (!content || content.markdown === row.markdown) {
          await client.query('UPDATE documents SET yjs_state = $2 WHERE id = $1', [docId, state])
          return 'state'
        }

        const { markdown, authorId } = content
        const words = countWords(markdown)
        await client.query(
          `UPDATE documents SET yjs_state = $2, markdown = $3, word_count = $4,
                  updated_by = COALESCE($5, updated_by), updated_at = now() WHERE id = $1`,
          [docId, state, markdown, words, authorId],
        )
        await maybeCreateVersionSnapshotLocked(client, docId, row.title, markdown, state, words, authorId)
        return 'content'
      })
      if (result === 'content') hooks.onDocsChanged?.({ docIds: [docId] })
      return result !== 'stale'
    },

    async saveContent(userId, docId, req, share = null) {
      const result = await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        // Lock document row FOR UPDATE so version_number and yjs_epoch never race across concurrent saves.
        const { rows: [locked] } = await client.query(
          'SELECT id FROM documents WHERE id = $1 AND trashed_at IS NULL FOR UPDATE',
          [docId],
        )
        if (!locked) throw new ApiProblem('documentNotFound')
        const row = await loadDocRow(userId, docId, false, client)
        if (!row) throw new ApiProblem('documentNotFound')
        const effective = withShareGrant(reader, share, row)
        authorize(effective, 'doc.read', onDocument(row), { ownerId: row.ownerId })
        authorize(effective, 'doc.write', onDocument(row), { ownerId: row.ownerId })
        if (req.source === 'editor' || (req.yjsEpoch !== undefined && req.yjsEpoch !== row.yjsEpoch)) {
          throw new ApiProblem('conflict', { detail: 'Reload the document to sync with its current editing session.' })
        }

        const nextTitle = req.title !== undefined ? (req.title.trim() || 'Untitled') : row.title
        const titleChanged = nextTitle !== row.title
        const words = countWords(req.markdown)
        const { rows: [updated] } = await client.query<{ updatedAt: Date; yjsEpoch: number }>(
          `UPDATE documents
              SET title = $2,
                  markdown = $3,
                  word_count = $4,
                  yjs_state = NULL,
                  yjs_epoch = yjs_epoch + 1,
                  updated_by = COALESCE($5, updated_by),
                  updated_at = now()
            WHERE id = $1
            RETURNING updated_at AS "updatedAt", yjs_epoch AS "yjsEpoch"`,
          [docId, nextTitle, req.markdown, words, userId],
        )

        const versionCreated = await maybeCreateVersionSnapshotLocked(
          client,
          docId,
          nextTitle,
          req.markdown,
          null,
          words,
          userId,
          { force: Boolean(req.createSnapshot), changeSummary: req.changeSummary },
        )

        return {
          updatedAt: updated.updatedAt.toISOString(),
          wordCount: words,
          versionCreated,
          yjsEpoch: updated.yjsEpoch,
          titleChanged,
        }
      })

      hooks.onDocEpochBumped?.(docId, result.yjsEpoch)
      hooks.onDocsChanged?.({ docIds: [docId], includeComments: result.titleChanged })
      return {
        updatedAt: result.updatedAt,
        wordCount: result.wordCount,
        versionCreated: result.versionCreated,
        yjsEpoch: result.yjsEpoch,
      }
    },

    async move(userId, docId, req, auditActor) {
      const { movedIds, accessChanged } = await withAccessLock(db, async client => {
        const reader = await loadReader(client, userId, 'includeTrash')
        const row = await loadDocRow(userId, docId, false, client)
        if (!row) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.write', onDocument(row), { ownerId: row.ownerId })

        const targetSpaceId = req.targetSpaceId ?? row.spaceId
        // Serialize tree mutations per space (ordered deterministically across two spaces to avoid deadlocks).
        const lockSpaces = [...new Set([row.spaceId, targetSpaceId])].sort()
        for (const sid of lockSpaces) {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`doc-tree:${sid}`])
        }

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
          const { rows: [parent] } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
            `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
               FROM documents d
               JOIN spaces sp ON sp.id = d.space_id
              WHERE d.id = $1 AND d.trashed_at IS NULL`,
            [req.targetParentId],
          )
          if (!parent || !can(reader.tree, reader.principal, 'doc.read', onDocument(parent), { ownerId: parent.ownerId })) {
            throw new ApiProblem('documentNotFound')
          }
          if (parent.spaceId !== targetSpaceId) {
            throw new ApiProblem('invalidInput', { detail: 'Target parent must be in the target space.' })
          }
          const { rows: [cycle] } = await client.query<{ found: boolean }>(
            `WITH RECURSIVE anc AS (
               SELECT id, parent_id, ARRAY[id] AS seen
                 FROM documents
                WHERE id = $1 AND trashed_at IS NULL
               UNION ALL
               SELECT d.id, d.parent_id, a.seen || d.id
                 FROM documents d
                 JOIN anc a ON d.id = a.parent_id
                WHERE d.trashed_at IS NULL AND NOT (d.id = ANY(a.seen))
             )
             SELECT EXISTS (SELECT 1 FROM anc WHERE id = $2) AS found`,
            [req.targetParentId, docId],
          )
          if (cycle?.found) throw new ApiProblem('cycleDetected')
        }

        const crossSpace = targetSpaceId !== row.spaceId
        const reparent = crossSpace || req.targetParentId !== row.parentId
        const { rows: branch } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
          `WITH RECURSIVE branch(id) AS (
             SELECT $1::uuid
             UNION
             SELECT d.id FROM documents d JOIN branch b ON d.parent_id = b.id WHERE $2
           )
           SELECT d.id, d.space_id AS "spaceId", s.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM branch JOIN documents d ON d.id = branch.id JOIN spaces s ON s.id = d.space_id`,
          [docId, reparent],
        )
        const affected = branch.map(page => page.id)
        const before = reparent ? await inheritedAudience(client, row.spaceId, affected) : new Set<string>()
        if (crossSpace) {
          await client.query('UPDATE documents SET space_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])',
            [affected, targetSpaceId])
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

        const after = reparent ? await inheritedAudience(client, targetSpaceId, affected) : before
        const expands = crossSpace || [...after].some(key => !before.has(key))
        const accessChanged = expands || before.size !== after.size
        if (accessChanged) {
          for (const page of branch) {
            // Authorize against the original snapshot. Never rely on rights
            // that this very move would give to the caller.
            const target = onDocument(page)
            const ctx = { ownerId: page.ownerId }
            authorize(reader, 'doc-binding.write', target, ctx)
            if (expands) {
              for (const capability of ofScope('document')) authorize(reader, capability, target, ctx)
            }
          }
          if (expands && !req.confirmAccessChange) {
            throw new ApiProblem('moveConfirmationRequired')
          }
        }

        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.move',
          targetType: 'Document',
          targetId: docId,
          before: { spaceId: row.spaceId, parentId: row.parentId },
          after: { spaceId: targetSpaceId, parentId: req.targetParentId, movedCount: affected.length },
        })
        if (accessChanged) {
          const moved = await loadDocRow(userId, docId, false, client)
          if (!moved) throw new ApiProblem('documentNotFound')
          authorize(await loadReader(client, userId), 'doc.read', onDocument(moved), { ownerId: moved.ownerId })
        }
        return { movedIds: affected, accessChanged }
      })
      if (accessChanged) hooks.onDocsEvicted?.(movedIds, 'Document access changed after move')
      hooks.onDocsChanged?.({ docIds: movedIds, includeComments: true })
      return this.get(userId, docId)
    },

    async duplicate(userId, docId, auditActor) {
      const source = await this.get(userId, docId)
      const copyTitle = `${source.title.slice(0, 233).trimEnd()} (Copy)`
      return this.create(
        userId,
        {
          spaceId: source.spaceId,
          parentId: source.parentId,
          title: copyTitle,
          icon: source.icon,
          docType: source.docType,
          markdown: source.markdown,
        },
        auditActor,
      )
    },

    async trash(userId, docId, auditActor) {
      const trashedIds = await withAccessLock(db, async client => {
        const reader = await loadReader(client, userId)
        const row = await loadDocRow(userId, docId, false, client)
        if (!row) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`doc-tree:${row.spaceId}`])

        // Trash the document atomically with its untrashed subtree so no children are orphaned under a trashed parent.
        const { rows: descendants } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
          `WITH RECURSIVE sub AS (
             SELECT id, ARRAY[id] AS seen FROM documents WHERE parent_id = $1 AND trashed_at IS NULL
             UNION ALL
             SELECT d.id, s.seen || d.id FROM documents d JOIN sub s ON d.parent_id = s.id WHERE d.trashed_at IS NULL AND NOT (d.id = ANY(s.seen))
           )
           SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id IN (SELECT id FROM sub)`,
          [docId],
        )
        const ids = [docId]
        for (const child of descendants) {
          authorize(reader, 'doc.delete', onDocument(child), { ownerId: child.ownerId })
          ids.push(child.id)
        }
        await client.query(
          'UPDATE documents SET trashed_at = now(), trashed_by = $2, updated_at = now() WHERE id = ANY($1::uuid[])',
          [ids, userId],
        )
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.trash',
          targetType: 'Document',
          targetId: docId,
          after: { title: row.title, trashedCount: ids.length },
        })
        return ids
      })
      hooks.onDocsEvicted?.(trashedIds, 'Document moved to trash')
      hooks.onDocsChanged?.({ docIds: trashedIds, deleted: true })
    },

    async restoreFromTrash(userId, docId, auditActor) {
      const restored = await withAccessLock(db, async client => {
        const reader = await loadReader(client, userId, 'includeTrash')
        const row = await loadDocRow(userId, docId, true, client)
        if (!row || !row.trashedAt) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
        // Restoring to the space root could silently discard inherited access.
        if (row.parentId) {
          const { rowCount } = await client.query(
            'SELECT 1 FROM documents WHERE id = $1 AND trashed_at IS NULL', [row.parentId],
          )
          if (!rowCount) throw new ApiProblem('conflict', { detail: 'Restore the parent page first.' })
        }
        await client.query(
          'UPDATE documents SET trashed_at = NULL, trashed_by = NULL, updated_at = now() WHERE id = $1',
          [docId],
        )
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.restore',
          targetType: 'Document',
          targetId: docId,
          after: { title: row.title },
        })
        return readDetail(client, userId, docId, 'mutation')
      })
      hooks.onDocsChanged?.({ docIds: [docId], includeComments: true })
      return restored
    },

    async purge(userId, docId, auditActor) {
      const storageKeys = await withAccessLock(db, async client => {
        const reader = await loadReader(client, userId, 'includeTrash')
        const row = await loadDocRow(userId, docId, true, client)
        if (!row || !row.trashedAt) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.delete', onDocument(row), { ownerId: row.ownerId })
        const filesRes = await client.query<{ storageKey: string }>(
          'SELECT storage_key AS "storageKey" FROM attachments WHERE document_id = $1',
          [docId],
        )
        await client.query("DELETE FROM user_favorites WHERE target_kind = 'doc' AND target_id = $1", [docId])
        await client.query('DELETE FROM documents WHERE id = $1', [docId])
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.purge',
          targetType: 'Document',
          targetId: docId,
          before: { title: row.title, spaceId: row.spaceId },
        })
        return filesRes.rows.map(r => r.storageKey)
      })
      hooks.onDocsEvicted?.([docId], 'Document permanently deleted')
      if (hooks.deleteAttachmentObject) {
        for (const key of storageKeys) {
          await hooks.deleteAttachmentObject(key).catch(() => undefined)
        }
      }
      hooks.onDocsChanged?.({ docIds: [docId], deleted: true })
    },

    async listSidebarPins(userId) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'favorite.read')
      const { rows } = await db.query<SidebarPin>(
        `SELECT d.id, d.title FROM sidebar_pins p
           JOIN documents d ON d.id = p.document_id
           JOIN spaces sp ON sp.id = d.space_id
          WHERE p.user_id = $1 AND d.trashed_at IS NULL AND sp.archived_at IS NULL AND ${docSeenWhere(2)}
          ORDER BY p.created_at DESC, d.id`,
        [userId, ...docSeenParams(docVisibilityOf(reader))],
      )
      return rows
    },

    async setSidebarPin(userId, documentId, pinned) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'favorite.write')
      if (!pinned) {
        await db.query('DELETE FROM sidebar_pins WHERE user_id = $1 AND document_id = $2', [userId, documentId])
        return
      }
      await requireReadableShortcut(reader, documentId)
      await db.query(
        'INSERT INTO sidebar_pins (user_id, document_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [userId, documentId],
      )
    },

    async toggleFavorite(userId, kind, targetId, favorite) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'favorite.write')
      if (favorite) {
        if (kind === 'doc') {
          await requireReadableShortcut(reader, targetId)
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
      if (input.spaceId) {
        const { rows: [space] } = await db.query<{ id: string; orgNodeId: string | null; ownerId: string | null }>(
          'SELECT id, org_node_id AS "orgNodeId", owner_id AS "ownerId" FROM spaces WHERE id = $1 AND archived_at IS NULL',
          [input.spaceId],
        )
        if (!space) throw new ApiProblem('spaceNotFound')
        authorize(reader, 'space.write', onSpace(space), { ownerId: space.ownerId })
      }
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
           JOIN users u ON u.id = d.owner_id
          WHERE d.trashed_at IS NULL AND sp.archived_at IS NULL`,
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

    async listForSpaceIndex(spaceId) {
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
           JOIN users u ON u.id = d.owner_id
          WHERE d.space_id = $1 AND d.trashed_at IS NULL AND sp.archived_at IS NULL`,
        [spaceId],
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
