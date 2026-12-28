import {
  NOTIFICATION_LIMIT_DEFAULT,
  NOTIFICATION_LIMIT_MAX,
  NOTIFICATION_SNIPPET_MAX,
  type NotificationKind,
  type NotificationsResponse,
  type NotificationView,
} from '#shared/notifications.ts'
import type { Database } from '../db.ts'
import { authorize } from '../access/authorize.ts'
import { loadPrincipalsBatch, loadReader, loadTree } from '../access/load.ts'
import { mentionRecipients } from '../access/mentions.ts'
import { can, GLOBAL, onDocument } from '../access/policy.ts'
import { docSeenParams, docSeenWhere, docVisibilityOf } from '../access/visibility.ts'

export interface NotificationListOptions {
  unreadOnly?: boolean
  limit?: number
}

export interface NotificationRepository {
  notify(input: {
    userId: string
    kind: NotificationKind
    actorId: string | null
    actorName: string
    documentId: string | null
    message: string
    payload?: Record<string, unknown>
  }): Promise<boolean>
  notifyMentions(input: {
    handles: readonly string[]
    actorId: string | null
    actorName: string
    documentId: string
    documentTitle: string
    threadId?: string | null
    snippet: string
  }): Promise<string[]>
  notifyCommentActivity(input: {
    kind: 'comment' | 'reply'
    actorId: string | null
    actorName: string
    documentId: string
    documentTitle: string
    threadId: string
    snippet: string
    participantIds?: readonly string[]
    excludeUserIds?: readonly string[]
  }): Promise<string[]>
  notifyDocumentShared(input: {
    actorId: string
    actorName: string
    documentId: string
    subject: { type: 'user'; id: string } | { type: 'group'; id: string }
    roleName: string
  }): Promise<string[]>
  list(userId: string, options?: NotificationListOptions): Promise<NotificationsResponse>
  setRead(userId: string, id: string, read: boolean): Promise<boolean>
  markAllRead(userId: string): Promise<void>
  markRead(userId: string, id?: string): Promise<void>
  remove(userId: string, id: string): Promise<boolean>
  removeMany(userId: string, ids: readonly string[]): Promise<void>
}

interface StoredPayload {
  threadId?: unknown
  snippet?: unknown
  roleName?: unknown
}

function cleanSnippet(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= NOTIFICATION_SNIPPET_MAX) return collapsed
  return `${collapsed.slice(0, NOTIFICATION_SNIPPET_MAX - 1)}…`
}

function hrefForNotification(documentId: string | null, threadId: string | null): string {
  if (!documentId) return '/notifications'
  const base = `/docs/${encodeURIComponent(documentId)}`
  return threadId ? `${base}?comment=${encodeURIComponent(threadId)}` : base
}

export function createNotificationRepository(
  db: Database,
  hooks: { onNotify?: (userIds: readonly string[]) => void } = {},
): NotificationRepository {
  async function insertMany(
    rows: Array<{
      userId: string
      kind: NotificationKind
      actorId: string | null
      actorName: string
      documentId: string | null
      message: string
      payload?: Record<string, unknown>
    }>,
  ): Promise<string[]> {
    const valid = rows.filter(row => !(row.actorId && row.actorId === row.userId))
    if (valid.length === 0) return []

    const notified: string[] = []
    for (const row of valid) {
      await db.query(
        `INSERT INTO notifications (user_id, kind, actor_id, actor_name, document_id, message, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [row.userId, row.kind, row.actorId, row.actorName, row.documentId, row.message, JSON.stringify(row.payload ?? {})],
      )
      notified.push(row.userId)
    }
    if (notified.length > 0) hooks.onNotify?.(notified)
    return notified
  }

  async function loadActiveDocument(documentId: string) {
    const { rows: [doc] } = await db.query<{
      id: string
      title: string
      spaceId: string
      orgNodeId: string | null
      ownerId: string
    }>(
      `SELECT d.id, d.title, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL AND sp.archived_at IS NULL`,
      [documentId],
    )
    return doc ?? null
  }

  return {
    async notify(input) {
      const inserted = await insertMany([input])
      return inserted.length > 0
    },

    async notifyMentions({ handles, actorId, actorName, documentId, documentTitle, threadId = null, snippet }) {
      const normalized = [...new Set(handles.map(h => h.trim().toLowerCase()).filter(Boolean))]
      if (normalized.length === 0) return []

      const doc = await loadActiveDocument(documentId)
      if (!doc) return []

      const recipients = await mentionRecipients(db, await loadTree(db), doc, actorId, { handles: normalized })
      if (recipients.length === 0) return []

      const preview = cleanSnippet(snippet)
      const payload: Record<string, unknown> = {
        snippet: preview,
        ...(threadId && { threadId }),
      }
      return insertMany(recipients.map(user => ({
        userId: user.id,
        kind: 'mention',
        actorId,
        actorName,
        documentId,
        message: `${actorName} mentioned you in "${documentTitle}": ${preview.slice(0, 140)}`,
        payload,
      })))
    },

    async notifyCommentActivity({
      kind,
      actorId,
      actorName,
      documentId,
      documentTitle,
      threadId,
      snippet,
      participantIds = [],
      excludeUserIds = [],
    }) {
      const doc = await loadActiveDocument(documentId)
      if (!doc) return []

      const excluded = new Set(excludeUserIds)
      if (actorId) excluded.add(actorId)

      const candidateIds = [...new Set([doc.ownerId, ...participantIds])].filter(id => id && !excluded.has(id))
      if (candidateIds.length === 0) return []

      const { rows: activeUsers } = await db.query<{ id: string }>(
        'SELECT id FROM users WHERE id = ANY($1::uuid[]) AND disabled_at IS NULL',
        [candidateIds],
      )
      if (activeUsers.length === 0) return []

      const tree = await loadTree(db)
      const principals = await loadPrincipalsBatch(db, activeUsers.map(u => u.id), { includePublic: false })
      const target = onDocument(doc)
      const ctx = { ownerId: doc.ownerId }

      const allowedIds: string[] = []
      for (const user of activeUsers) {
        const principal = principals.get(user.id)
        if (!principal) continue
        if (!can(tree, principal, 'notification.read', GLOBAL)) continue
        if (!can(tree, principal, 'doc.read', target, ctx) || !can(tree, principal, 'doc.review', target, ctx)) continue
        allowedIds.push(user.id)
      }
      if (allowedIds.length === 0) return []

      const preview = cleanSnippet(snippet)
      const actionText = kind === 'reply' ? 'replied to a comment in' : 'commented on'
      return insertMany(allowedIds.map(userId => ({
        userId,
        kind,
        actorId,
        actorName,
        documentId,
        message: `${actorName} ${actionText} "${documentTitle}": ${preview.slice(0, 140)}`,
        payload: { threadId, snippet: preview },
      })))
    },

    async notifyDocumentShared({ actorId, actorName, documentId, subject, roleName }) {
      const doc = await loadActiveDocument(documentId)
      if (!doc) return []

      const { rows: activeUsers } = subject.type === 'user'
        ? await db.query<{ id: string }>(
            'SELECT id FROM users WHERE id = $1 AND disabled_at IS NULL AND id IS DISTINCT FROM $2',
            [subject.id, actorId],
          )
        : await db.query<{ id: string }>(
            `SELECT u.id
               FROM group_memberships gm
               JOIN users u ON u.id = gm.user_id
              WHERE gm.group_id = $1 AND u.disabled_at IS NULL AND u.id IS DISTINCT FROM $2`,
            [subject.id, actorId],
          )
      if (activeUsers.length === 0) return []

      const tree = await loadTree(db)
      const principals = await loadPrincipalsBatch(db, activeUsers.map(u => u.id), { includePublic: false })
      const target = onDocument(doc)
      const ctx = { ownerId: doc.ownerId }

      const allowedIds: string[] = []
      for (const user of activeUsers) {
        const principal = principals.get(user.id)
        if (!principal) continue
        if (!can(tree, principal, 'notification.read', GLOBAL)) continue
        if (!can(tree, principal, 'doc.read', target, ctx)) continue
        allowedIds.push(user.id)
      }
      if (allowedIds.length === 0) return []

      return insertMany(allowedIds.map(userId => ({
        userId,
        kind: 'share',
        actorId,
        actorName,
        documentId,
        message: `${actorName} shared "${doc.title}" with you (${roleName})`,
        payload: { roleName },
      })))
    },

    async list(userId, options = {}) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.read')
      const limit = Math.max(1, Math.min(NOTIFICATION_LIMIT_MAX, options.limit ?? NOTIFICATION_LIMIT_DEFAULT))
      const unreadOnly = Boolean(options.unreadOnly)

      const baseParams = [userId, ...docSeenParams(docVisibilityOf(reader))]
      // Discussion and history previews require the same permissions as their source.
      const review = docSeenWhere(baseParams.length + 1)
      baseParams.push(...docSeenParams(docVisibilityOf(reader, 'doc.review')))
      const visibilityPredicate = `(n.document_id IS NULL OR (d.id IS NOT NULL AND sp.archived_at IS NULL
        AND ${docSeenWhere(2)} AND (n.kind = 'share' OR ${review})))`

      const listParams = [...baseParams, limit]
      const limitParam = `$${listParams.length}`
      const unreadClause = unreadOnly ? ' AND n.read_at IS NULL' : ''

      const [rowsRes, unreadRes] = await Promise.all([
        db.query<{
          id: string
          kind: NotificationKind
          actorName: string
          documentId: string | null
          documentTitle: string | null
          message: string
          payload: StoredPayload | null
          readAt: Date | null
          createdAt: Date
        }>(
          `SELECT n.id, n.kind, n.actor_name AS "actorName", n.document_id AS "documentId",
                  d.title AS "documentTitle", n.message, n.payload, n.read_at AS "readAt", n.created_at AS "createdAt"
             FROM notifications n
             LEFT JOIN documents d ON d.id = n.document_id AND d.trashed_at IS NULL
             LEFT JOIN spaces sp ON sp.id = d.space_id
            WHERE n.user_id = $1 AND ${visibilityPredicate}${unreadClause}
            ORDER BY n.created_at DESC
            LIMIT ${limitParam}`,
          listParams,
        ),
        db.query<{ count: string }>(
          `SELECT count(*)::text AS count
             FROM notifications n
             LEFT JOIN documents d ON d.id = n.document_id AND d.trashed_at IS NULL
             LEFT JOIN spaces sp ON sp.id = d.space_id
            WHERE n.user_id = $1 AND n.read_at IS NULL AND ${visibilityPredicate}`,
          baseParams,
        ),
      ])

      const visible: NotificationView[] = rowsRes.rows.map(row => {
        const p = row.payload ?? {}
        const threadId = typeof p.threadId === 'string' && p.threadId.length > 0 ? p.threadId : null
        const snippet = typeof p.snippet === 'string' && p.snippet.length > 0 ? p.snippet : null
        const roleName = typeof p.roleName === 'string' && p.roleName.length > 0 ? p.roleName : undefined
        return {
          id: row.id,
          kind: row.kind,
          actorName: row.actorName,
          documentId: row.documentId,
          documentTitle: row.documentTitle,
          threadId,
          message: row.message,
          snippet,
          ...(roleName && { roleName }),
          href: hrefForNotification(row.documentId, threadId),
          read: row.readAt !== null,
          readAt: row.readAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        }
      })

      return {
        unreadCount: Number(unreadRes.rows[0]?.count ?? 0),
        notifications: visible,
      }
    },

    async setRead(userId, id, read) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.write')
      const res = await db.query(
        read
          ? 'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING id'
          : 'UPDATE notifications SET read_at = NULL WHERE id = $1 AND user_id = $2 RETURNING id',
        [id, userId],
      )
      return res.rows.length > 0
    },

    async markAllRead(userId) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.write')
      await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [userId])
    },

    async markRead(userId, id) {
      if (id) await this.setRead(userId, id, true)
      else await this.markAllRead(userId)
    },

    async remove(userId, id) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.write')
      const res = await db.query('DELETE FROM notifications WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId])
      return res.rows.length > 0
    },

    async removeMany(userId, ids) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.write')
      const unique = [...new Set(ids)]
      if (unique.length === 0) return
      await db.query('DELETE FROM notifications WHERE user_id = $1 AND id = ANY($2::uuid[])', [userId, unique])
    },
  }
}
