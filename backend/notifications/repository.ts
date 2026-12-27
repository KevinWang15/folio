import type { NotificationKind, NotificationsResponse, NotificationView } from '#shared/notifications.ts'
import type { Database } from '../db.ts'
import { authorize } from '../access/authorize.ts'
import { loadPrincipal, loadReader, loadTree } from '../access/load.ts'
import { can, onDocument } from '../access/policy.ts'
import { docSeenParams, docSeenWhere, docVisibilityOf } from '../access/visibility.ts'

export interface NotificationRepository {
  notify(input: {
    userId: string
    kind: NotificationKind
    actorId: string | null
    actorName: string
    documentId: string | null
    message: string
    payload?: Record<string, unknown>
  }): Promise<void>
  notifyMentions(input: {
    handles: readonly string[]
    actorId: string | null
    actorName: string
    documentId: string
    documentTitle: string
    snippet: string
  }): Promise<void>
  list(userId: string): Promise<NotificationsResponse>
  markRead(userId: string, id?: string): Promise<void>
}

export function createNotificationRepository(db: Database): NotificationRepository {
  return {
    async notify({ userId, kind, actorId, actorName, documentId, message, payload = {} }) {
      if (actorId && actorId === userId) return
      await db.query(
        `INSERT INTO notifications (user_id, kind, actor_id, actor_name, document_id, message, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [userId, kind, actorId, actorName, documentId, message, JSON.stringify(payload)],
      )
    },

    async notifyMentions({ handles, actorId, actorName, documentId, documentTitle, snippet }) {
      const normalized = [...new Set(handles.map(h => h.trim().toLowerCase()).filter(Boolean))]
      if (normalized.length === 0) return

      const { rows: [doc] } = await db.query<{
        id: string
        spaceId: string
        orgNodeId: string | null
        ownerId: string
      }>(
        `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
          WHERE d.id = $1 AND d.trashed_at IS NULL`,
        [documentId],
      )
      if (!doc) return

      const [tree, usersRes] = await Promise.all([
        loadTree(db),
        db.query<{ id: string }>(
          'SELECT id FROM users WHERE lower(username) = ANY($1::text[])',
          [normalized],
        ),
      ])

      const target = onDocument(doc)
      for (const user of usersRes.rows) {
        if (user.id === actorId) continue
        // Never leak private document titles or mention snippets to users who cannot read the document.
        const recipient = await loadPrincipal(db, user.id)
        if (!can(tree, recipient, 'doc.read', target, { ownerId: doc.ownerId })) continue
        if (!can(tree, recipient, 'doc.review', target, { ownerId: doc.ownerId })) continue
        await this.notify({
          userId: user.id,
          kind: 'mention',
          actorId,
          actorName,
          documentId,
          message: `${actorName} mentioned you in "${documentTitle}": ${snippet.slice(0, 140)}`,
        })
      }
    },

    async list(userId) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.read')
      const params = [userId, ...docSeenParams(docVisibilityOf(reader))]
      // Old mention snippets must disappear if a reviewer only retains public access.
      const review = docSeenWhere(params.length + 1)
      params.push(...docSeenParams(docVisibilityOf(reader, 'doc.review')))
      const visibilityPredicate = `(n.document_id IS NULL OR (d.id IS NOT NULL AND sp.archived_at IS NULL
        AND ${docSeenWhere(2)} AND (n.kind <> 'mention' OR ${review})))`

      const [rowsRes, unreadRes] = await Promise.all([
        db.query<{
          id: string
          kind: NotificationKind
          actorName: string
          documentId: string | null
          documentTitle: string | null
          message: string
          readAt: Date | null
          createdAt: Date
        }>(
          `SELECT n.id, n.kind, n.actor_name AS "actorName", n.document_id AS "documentId",
                  d.title AS "documentTitle", n.message, n.read_at AS "readAt", n.created_at AS "createdAt"
             FROM notifications n
             LEFT JOIN documents d ON d.id = n.document_id AND d.trashed_at IS NULL
             LEFT JOIN spaces sp ON sp.id = d.space_id
            WHERE n.user_id = $1 AND ${visibilityPredicate}
            ORDER BY n.created_at DESC
            LIMIT 50`,
          params,
        ),
        db.query<{ count: string }>(
          `SELECT count(*)::text AS count
             FROM notifications n
             LEFT JOIN documents d ON d.id = n.document_id AND d.trashed_at IS NULL
             LEFT JOIN spaces sp ON sp.id = d.space_id
            WHERE n.user_id = $1 AND n.read_at IS NULL AND ${visibilityPredicate}`,
          params,
        ),
      ])

      const visible: NotificationView[] = rowsRes.rows.map(row => ({
        id: row.id,
        kind: row.kind,
        actorName: row.actorName,
        documentId: row.documentId,
        documentTitle: row.documentTitle,
        message: row.message,
        readAt: row.readAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }))

      return {
        unreadCount: Number(unreadRes.rows[0]?.count ?? 0),
        notifications: visible,
      }
    },

    async markRead(userId, id) {
      const reader = await loadReader(db, userId)
      authorize(reader, 'notification.write')
      if (id) {
        await db.query('UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2', [id, userId])
      } else {
        await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [userId])
      }
    },
  }
}
