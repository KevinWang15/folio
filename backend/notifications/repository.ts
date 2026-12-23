import type { NotificationKind, NotificationsResponse, NotificationView } from '#shared/notifications.ts'
import type { Database } from '../db.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { can, onDocument } from '../access/policy.ts'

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
      const { rows: users } = await db.query<{ id: string }>(
        'SELECT id FROM users WHERE lower(username) = ANY($1::text[])',
        [normalized],
      )
      for (const user of users) {
        if (user.id === actorId) continue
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
      const { rows } = await db.query<{
        id: string
        kind: NotificationKind
        actorName: string
        documentId: string | null
        documentTitle: string | null
        docSpaceId: string | null
        docOrgNodeId: string | null
        docOwnerId: string | null
        message: string
        readAt: Date | null
        createdAt: Date
      }>(
        `SELECT n.id, n.kind, n.actor_name AS "actorName", n.document_id AS "documentId",
                d.title AS "documentTitle", d.space_id AS "docSpaceId", sp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId",
                n.message, n.read_at AS "readAt", n.created_at AS "createdAt"
           FROM notifications n
           LEFT JOIN documents d ON d.id = n.document_id
           LEFT JOIN spaces sp ON sp.id = d.space_id
          WHERE n.user_id = $1
          ORDER BY n.created_at DESC
          LIMIT 50`,
        [userId],
      )
      // Live RBAC check on read so revoked document access hides earlier notifications immediately.
      const visible: NotificationView[] = []
      for (const row of rows) {
        if (row.documentId && row.docSpaceId) {
          const allowed = can(
            reader.tree,
            reader.principal,
            'doc.read',
            onDocument({ id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }),
            { ownerId: row.docOwnerId },
          )
          if (!allowed) continue
        }
        visible.push({
          id: row.id,
          kind: row.kind,
          actorName: row.actorName,
          documentId: row.documentId,
          documentTitle: row.documentTitle,
          message: row.message,
          readAt: row.readAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })
      }
      return {
        unreadCount: visible.filter(n => n.readAt === null).length,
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
