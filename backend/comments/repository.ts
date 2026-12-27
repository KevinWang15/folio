import { randomUUID } from 'node:crypto'
import { extractMentionsFromText } from 'markora/mentions'
import type { CommentMessageView, CommentThreadView, MentionCandidate } from '#shared/documents.ts'
import type { Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize, authorizeReview } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { mentionRecipients } from '../access/mentions.ts'
import { can, onDocument } from '../access/policy.ts'
import type { NotificationRepository } from '../notifications/repository.ts'
import type { ResolvedShareGrant } from '../shares/repository.ts'

export interface SyncedThreadPayload {
  id: string
  quoteText?: string
  anchor?: Record<string, unknown> | null
  color?: string
  status?: 'open' | 'resolved'
  messages: Array<{
    id: string
    authorName: string
    authorColor?: string
    body: string
    createdAt?: string
  }>
}

export interface IndexedCommentRecord {
  id: string
  documentId: string
  documentTitle: string
  spaceId: string
  spaceName: string
  orgNodeId: string | null
  ownerId: string
  trashed: boolean
  quoteText: string
  bodies: string[]
  authors: string[]
  updatedAt: string
}

export interface CommentRepository {
  mentions(userId: string, documentId: string, query: string, share: ResolvedShareGrant | null): Promise<MentionCandidate[]>
  list(userId: string | null, documentId: string, share?: ResolvedShareGrant | null): Promise<CommentThreadView[]>
  syncFromEditor(userId: string | null, actorName: string, documentId: string, threads: readonly SyncedThreadPayload[], share?: ResolvedShareGrant | null): Promise<void>
  createThread(userId: string | null, actorName: string, documentId: string, input: { quoteText?: string; color?: string; body: string }, share?: ResolvedShareGrant | null): Promise<CommentThreadView>
  addReply(userId: string | null, actorName: string, documentId: string, threadId: string, body: string, share?: ResolvedShareGrant | null): Promise<CommentMessageView>
  setStatus(userId: string | null, documentId: string, threadId: string, status: 'open' | 'resolved', share?: ResolvedShareGrant | null): Promise<void>
  deleteThread(userId: string | null, documentId: string, threadId: string, share?: ResolvedShareGrant | null): Promise<void>
  listAllForIndex(): Promise<IndexedCommentRecord[]>
  listForDocumentIndex(documentId: string): Promise<IndexedCommentRecord[]>
}

export function createCommentRepository(
  db: Database,
  notifications: NotificationRepository,
  hooks: { onCommentsChanged?: (documentId: string) => void } = {},
): CommentRepository {
  async function loadDoc(documentId: string) {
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
    if (!doc) throw new ApiProblem('documentNotFound')
    return doc
  }

  async function queryThreads(documentId: string): Promise<CommentThreadView[]> {
    const [threadsRes, msgsRes] = await Promise.all([
      db.query<{
        id: string
        documentId: string
        quoteText: string
        anchor: Record<string, unknown> | null
        color: string
        status: 'open' | 'resolved'
        createdBy: string | null
        createdByName: string | null
        createdAt: Date
        updatedAt: Date
      }>(
        `SELECT c.id, c.document_id AS "documentId", c.quote_text AS "quoteText", c.anchor,
                c.color, c.status, c.created_by AS "createdBy", u.name AS "createdByName",
                c.created_at AS "createdAt", c.updated_at AS "updatedAt"
           FROM document_comments c
           LEFT JOIN users u ON u.id = c.created_by
          WHERE c.document_id = $1
          ORDER BY c.created_at ASC`,
        [documentId],
      ),
      db.query<{
        id: string
        threadId: string
        authorId: string | null
        authorName: string
        authorColor: string | null
        body: string
        mentions: string[]
        createdAt: Date
        updatedAt: Date
      }>(
        `SELECT m.id, m.thread_id AS "threadId", m.author_id AS "authorId",
                m.author_name AS "authorName", m.author_color AS "authorColor",
                m.body, m.mentions, m.created_at AS "createdAt", m.updated_at AS "updatedAt"
           FROM document_comment_messages m
           JOIN document_comments c ON c.id = m.thread_id
          WHERE c.document_id = $1
          ORDER BY m.created_at ASC`,
        [documentId],
      ),
    ])

    const byThread = new Map<string, CommentMessageView[]>()
    for (const m of msgsRes.rows) {
      const list = byThread.get(m.threadId) ?? []
      list.push({
        id: m.id,
        threadId: m.threadId,
        authorId: m.authorId,
        authorName: m.authorName,
        ...(m.authorColor && { authorColor: m.authorColor }),
        body: m.body,
        mentions: m.mentions ?? [],
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })
      byThread.set(m.threadId, list)
    }

    return threadsRes.rows.map(t => ({
      id: t.id,
      documentId: t.documentId,
      quoteText: t.quoteText,
      anchor: t.anchor,
      color: t.color,
      status: t.status,
      createdBy: t.createdBy,
      createdByName: t.createdByName ?? byThread.get(t.id)?.[0]?.authorName ?? 'Anonymous',
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      messages: byThread.get(t.id) ?? [],
    }))
  }

  async function queryIndexed(documentId?: string): Promise<IndexedCommentRecord[]> {
    const { rows } = await db.query<{
      id: string
      documentId: string
      documentTitle: string
      spaceId: string
      spaceName: string
      orgNodeId: string | null
      ownerId: string
      trashedAt: Date | null
      quoteText: string
      bodies: string[]
      authors: string[]
      updatedAt: Date
    }>(
      `SELECT c.id, c.document_id AS "documentId", d.title AS "documentTitle",
              d.space_id AS "spaceId", sp.name AS "spaceName", sp.org_node_id AS "orgNodeId",
              d.owner_id AS "ownerId", d.trashed_at AS "trashedAt",
              c.quote_text AS "quoteText",
              COALESCE(array_agg(m.body ORDER BY m.created_at) FILTER (WHERE m.body IS NOT NULL), '{}') AS bodies,
              COALESCE(array_agg(DISTINCT m.author_name) FILTER (WHERE m.author_name IS NOT NULL), '{}') AS authors,
              c.updated_at AS "updatedAt"
         FROM document_comments c
         JOIN documents d ON d.id = c.document_id AND d.trashed_at IS NULL
         JOIN spaces sp ON sp.id = d.space_id AND sp.archived_at IS NULL
         LEFT JOIN document_comment_messages m ON m.thread_id = c.id
        ${documentId ? 'WHERE c.document_id = $1' : ''}
        GROUP BY c.id, d.id, sp.id`,
      documentId ? [documentId] : [],
    )
    return rows.map(r => ({
      id: r.id,
      documentId: r.documentId,
      documentTitle: r.documentTitle,
      spaceId: r.spaceId,
      spaceName: r.spaceName,
      orgNodeId: r.orgNodeId,
      ownerId: r.ownerId,
      trashed: r.trashedAt !== null,
      quoteText: r.quoteText,
      bodies: r.bodies,
      authors: r.authors,
      updatedAt: r.updatedAt.toISOString(),
    }))
  }

  return {
    async mentions(userId, documentId, query, share) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      const target = onDocument(doc)
      const ctx = { ownerId: doc.ownerId }
      if (!can(reader.tree, reader.principal, 'doc.write', target, ctx)
        && !can(reader.tree, reader.principal, 'doc.suggest', target, ctx)) {
        authorize(reader, 'doc.comment', target, ctx)
      }
      return mentionRecipients(db, reader.tree, doc, userId, { query })
    },

    async list(userId, documentId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      return queryThreads(documentId)
    },

    async syncFromEditor(userId, actorName, documentId, threads, share = null) {
      const totalMessages = threads.reduce((sum, t) => sum + t.messages.length, 0)
      if (totalMessages > 500) {
        throw new ApiProblem('invalidInput', { detail: 'Too many comment messages in a single sync payload.' })
      }
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      const target = onDocument(doc)
      const ctx = { ownerId: doc.ownerId }
      authorizeReview(reader, doc)
      authorize(reader, 'doc.comment', target, ctx)
      const canWrite = can(reader.tree, reader.principal, 'doc.write', target, ctx)

      const newMentions: Array<{ handles: string[]; snippet: string }> = []
      await transaction(db, async client => {
        // Serialize concurrent comment syncs / replies per document.
        await client.query('SELECT id FROM documents WHERE id = $1 AND trashed_at IS NULL FOR UPDATE', [documentId])

        const existingMsgs = await client.query<{ id: string; mentions: string[] }>(
          'SELECT m.id, m.mentions FROM document_comment_messages m JOIN document_comments c ON c.id = m.thread_id WHERE c.document_id = $1',
          [documentId],
        )
        const priorMentions = new Map(existingMsgs.rows.map(r => [r.id, new Set(r.mentions.map(h => h.toLowerCase()))]))

        // Guard against cross-document thread/message ID collisions (IDOR prevention).
        const incomingThreadIds = threads.map(t => t.id)
        if (incomingThreadIds.length > 0) {
          const { rows: foreignThreads } = await client.query<{ id: string }>(
            'SELECT id FROM document_comments WHERE id = ANY($1::text[]) AND document_id <> $2',
            [incomingThreadIds, documentId],
          )
          if (foreignThreads.length > 0) {
            throw new ApiProblem('forbidden', { detail: 'Comment thread belongs to another document.' })
          }
        }
        const incomingMsgIds = threads.flatMap(t => t.messages.map(m => m.id))
        if (incomingMsgIds.length > 0) {
          const { rows: foreignMsgs } = await client.query<{ id: string }>(
            `SELECT m.id
               FROM document_comment_messages m
               JOIN document_comments c ON c.id = m.thread_id
              WHERE m.id = ANY($1::text[]) AND c.document_id <> $2`,
            [incomingMsgIds, documentId],
          )
          if (foreignMsgs.length > 0) {
            throw new ApiProblem('forbidden', { detail: 'Comment message belongs to another document.' })
          }
        }

        // Only prune anchored threads created by the current authenticated caller so an editor sync
        // never silently wipes commenter threads or REST-created comments from other users.
        if (userId) {
          if (incomingThreadIds.length === 0) {
            await client.query(
              'DELETE FROM document_comments WHERE document_id = $1 AND anchor IS NOT NULL AND created_by = $2',
              [documentId, userId],
            )
          } else {
            await client.query(
              'DELETE FROM document_comments WHERE document_id = $1 AND anchor IS NOT NULL AND created_by = $2 AND NOT (id = ANY($3::text[]))',
              [documentId, userId, incomingThreadIds],
            )
          }
        }

        for (const t of threads) {
          await client.query(
            `INSERT INTO document_comments (id, document_id, quote_text, anchor, color, status, created_by, updated_at)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, now())
             ON CONFLICT (id) DO UPDATE
               SET quote_text = CASE WHEN $8::boolean OR document_comments.created_by = $7 THEN excluded.quote_text ELSE document_comments.quote_text END,
                   anchor = COALESCE(excluded.anchor, document_comments.anchor),
                   color = CASE WHEN $8::boolean OR document_comments.created_by = $7 THEN excluded.color ELSE document_comments.color END,
                   status = excluded.status,
                   updated_at = now()
             WHERE document_comments.document_id = $2`,
            [t.id, documentId, t.quoteText ?? '', t.anchor ? JSON.stringify(t.anchor) : null, t.color ?? 'yellow', t.status ?? 'open', userId, canWrite],
          )

          // Only prune missing messages authored by the caller (preserves concurrent replies from other users).
          if (userId) {
            const keepMsgIds = t.messages.map(m => m.id)
            if (keepMsgIds.length === 0) {
              await client.query(
                `DELETE FROM document_comment_messages m
                  USING document_comments c
                  WHERE m.thread_id = c.id AND c.id = $1 AND c.document_id = $2 AND m.author_id = $3`,
                [t.id, documentId, userId],
              )
            } else {
              await client.query(
                `DELETE FROM document_comment_messages m
                  USING document_comments c
                  WHERE m.thread_id = c.id AND c.id = $1 AND c.document_id = $2 AND m.author_id = $3 AND NOT (m.id = ANY($4::text[]))`,
                [t.id, documentId, userId, keepMsgIds],
              )
            }
          }

          for (const m of t.messages) {
            const handles = extractMentionsFromText(m.body)
            // Always derive author_id & author_name server-side for newly inserted messages (prevents spoofing),
            // and restrict edits of existing messages to the original author or document writers.
            const saved = await client.query(
              `INSERT INTO document_comment_messages (id, thread_id, author_id, author_name, author_color, body, mentions, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7::text[], now())
               ON CONFLICT (id) DO UPDATE
                 SET body = excluded.body,
                     mentions = excluded.mentions,
                     updated_at = now()
               WHERE document_comment_messages.thread_id = $2
                 AND document_comment_messages.body IS DISTINCT FROM excluded.body
                 AND ($8::boolean OR (document_comment_messages.author_id IS NOT NULL AND document_comment_messages.author_id = $3))`,
              [m.id, t.id, userId, actorName, m.authorColor ?? null, m.body, handles, canWrite],
            )
            // A full editor snapshot can contain unchanged or non-writable messages.
            if (!saved.rowCount || !handles.length || newMentions.length >= 20) continue
            const prior = priorMentions.get(m.id)
            const added = handles.map(h => h.toLowerCase()).filter(h => !prior?.has(h))
            if (added.length) newMentions.push({ handles: added.slice(0, 10), snippet: m.body })
          }
        }
      })

      const seenHandles = new Set<string>()
      for (const item of newMentions) {
        if (seenHandles.size >= 20) break
        const fresh = item.handles.filter(h => !seenHandles.has(h)).slice(0, 20 - seenHandles.size)
        for (const h of fresh) seenHandles.add(h)
        if (fresh.length === 0) continue
        await notifications.notifyMentions({
          handles: fresh,
          actorId: userId,
          actorName,
          documentId,
          documentTitle: doc.title,
          snippet: item.snippet,
        }).catch(() => undefined)
      }
      hooks.onCommentsChanged?.(documentId)
    },

    async createThread(userId, actorName, documentId, input, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      authorize(reader, 'doc.comment', onDocument(doc), { ownerId: doc.ownerId })
      const threadId = `t_${randomUUID().slice(0, 12)}`
      const msgId = `m_${randomUUID().slice(0, 12)}`
      const handles = extractMentionsFromText(input.body)
      await transaction(db, async client => {
        await client.query(
          `INSERT INTO document_comments (id, document_id, quote_text, color, status, created_by)
           VALUES ($1, $2, $3, $4, 'open', $5)`,
          [threadId, documentId, input.quoteText ?? '', input.color ?? 'yellow', userId],
        )
        await client.query(
          `INSERT INTO document_comment_messages (id, thread_id, author_id, author_name, body, mentions)
           VALUES ($1, $2, $3, $4, $5, $6::text[])`,
          [msgId, threadId, userId, actorName, input.body, handles],
        )
      })
      if (handles.length > 0) {
        await notifications.notifyMentions({
          handles,
          actorId: userId,
          actorName,
          documentId,
          documentTitle: doc.title,
          snippet: input.body,
        }).catch(() => undefined)
      }
      hooks.onCommentsChanged?.(documentId)
      const list = await queryThreads(documentId)
      return list.find(t => t.id === threadId)!
    },

    async addReply(userId, actorName, documentId, threadId, body, share = null) {
      const msgId = `m_${randomUUID().slice(0, 12)}`
      const handles = [...extractMentionsFromText(body)]
      const { docTitle, createdAt } = await transaction(db, async client => {
        const doc = await loadDoc(documentId)
        const reader = withShareGrant(await loadReader(client, userId), share, doc)
        authorizeReview(reader, doc)
        authorize(reader, 'doc.comment', onDocument(doc), { ownerId: doc.ownerId })

        // Verify the thread strictly belongs to this document (prevents cross-doc reply injection).
        const { rows: [thread] } = await client.query<{ id: string }>(
          'SELECT id FROM document_comments WHERE id = $1 AND document_id = $2 FOR UPDATE',
          [threadId, documentId],
        )
        if (!thread) throw new ApiProblem('notFound', { detail: 'Comment thread not found in this document.' })

        const { rows: [row] } = await client.query<{ createdAt: Date }>(
          `INSERT INTO document_comment_messages (id, thread_id, author_id, author_name, body, mentions)
           VALUES ($1, $2, $3, $4, $5, $6::text[])
           RETURNING created_at AS "createdAt"`,
          [msgId, threadId, userId, actorName, body, handles],
        )
        await client.query('UPDATE document_comments SET updated_at = now() WHERE id = $1 AND document_id = $2', [threadId, documentId])
        return { docTitle: doc.title, createdAt: row.createdAt }
      })
      if (handles.length > 0) {
        await notifications.notifyMentions({
          handles,
          actorId: userId,
          actorName,
          documentId,
          documentTitle: docTitle,
          snippet: body,
        }).catch(() => undefined)
      }
      hooks.onCommentsChanged?.(documentId)
      return {
        id: msgId,
        threadId,
        authorId: userId,
        authorName: actorName,
        body,
        mentions: handles,
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      }
    },

    async setStatus(userId, documentId, threadId, status, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      authorize(reader, 'doc.comment', onDocument(doc), { ownerId: doc.ownerId })
      const { rowCount } = await db.query(
        'UPDATE document_comments SET status = $3, resolved_by = CASE WHEN $3 = \'resolved\' THEN $4::uuid ELSE NULL END, updated_at = now() WHERE id = $1 AND document_id = $2',
        [threadId, documentId, status, userId],
      )
      if (!rowCount) throw new ApiProblem('notFound', { detail: 'Comment thread not found.' })
      hooks.onCommentsChanged?.(documentId)
    },

    async deleteThread(userId, documentId, threadId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      const target = onDocument(doc)
      const ctx = { ownerId: doc.ownerId }
      authorizeReview(reader, doc)
      authorize(reader, 'doc.comment', target, ctx)

      const { rows: [thread] } = await db.query<{ createdBy: string | null }>(
        'SELECT created_by AS "createdBy" FROM document_comments WHERE id = $1 AND document_id = $2',
        [threadId, documentId],
      )
      if (!thread) throw new ApiProblem('notFound', { detail: 'Comment thread not found.' })

      const isOwner = userId !== null && thread.createdBy === userId
      const canModerate =
        can(reader.tree, reader.principal, 'doc.write', target, ctx)
        || can(reader.tree, reader.principal, 'doc.delete', target, ctx)
      if (!isOwner && !canModerate) {
        throw new ApiProblem('forbidden', { detail: 'Only the thread author or document editors may delete this thread.' })
      }

      await db.query('DELETE FROM document_comments WHERE id = $1 AND document_id = $2', [threadId, documentId])
      hooks.onCommentsChanged?.(documentId)
    },

    listAllForIndex() {
      return queryIndexed()
    },

    listForDocumentIndex(documentId) {
      return queryIndexed(documentId)
    },
  }
}
