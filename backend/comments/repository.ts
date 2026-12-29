import { randomUUID } from 'node:crypto'
import { commentMentionHandles } from '../markdown.ts'
import type { CommentAnchor, CommentOverlap, CommentMessageView, CommentStatus, CommentThreadView, MentionCandidate } from '#shared/documents.ts'
import { readSnapshot, transaction, type Client, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize, authorizeReview } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { mentionRecipients } from '../access/mentions.ts'
import { can, onDocument } from '../access/policy.ts'
import type { NotificationRepository } from '../notifications/repository.ts'
import type { ResolvedShareGrant } from '../shares/repository.ts'
import { commentPolicy, commentTarget } from './policy.ts'

type Actor = { id: string | null; name: string }
type Policy = ReturnType<typeof commentPolicy>

/** The name of an anonymous share-link visitor. Their threads and messages have no user id. */
export const GUEST_NAME = 'Guest'

export type CommentMutation =
  | { type: 'create'; quoteText?: string; anchor?: CommentAnchor; overlap?: CommentOverlap; color?: string; body: string }
  | { type: 'reply'; threadId: string; body: string }
  | { type: 'status'; threadId: string; status: CommentStatus }
  | { type: 'color'; threadId: string; color: string }
  | { type: 'deleteThread'; threadId: string }
  | { type: 'editMessage'; threadId: string; messageId: string; body: string }
  | { type: 'deleteMessage'; threadId: string; messageId: string }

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
  mutate(actor: Actor, documentId: string, action: CommentMutation, share: ResolvedShareGrant | null): Promise<CommentThreadView | CommentMessageView | void>
  listAllForIndex(): Promise<IndexedCommentRecord[]>
  listForDocumentIndex(documentId: string): Promise<IndexedCommentRecord[]>
  listForSpaceIndex(spaceId: string): Promise<IndexedCommentRecord[]>
}

/** Replacing and merging highlights both remove threads. Check every source before changing any. */
async function combineThreads(client: Client, documentId: string, target: string, overlap: CommentOverlap, policy: Policy) {
  const ids = overlap.threads.map(t => t.id)
  const { rows } = await client.query<{ id: string; quoteText: string; createdBy: string | null; updatedAt: Date; status: CommentStatus }>(
    `SELECT id, quote_text AS "quoteText", created_by AS "createdBy", updated_at AS "updatedAt", status FROM document_comments
      WHERE document_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR UPDATE`,
    [documentId, ids],
  )
  if (rows.length !== ids.length) throw new ApiProblem('conflict', { detail: 'An overlapping thread changed.' })
  for (const row of rows) {
    if (commentTarget(row.quoteText) !== 'passage') throw new ApiProblem('invalidInput', { detail: 'Only passage comments can overlap.' })
    if (!policy.thread(row.createdBy, row.status, 'passage').canDelete) throw new ApiProblem('forbidden')
    if (row.status !== 'open' || row.updatedAt.toISOString() !== overlap.threads.find(t => t.id === row.id)?.updatedAt) {
      throw new ApiProblem('conflict', { detail: 'An overlapping thread changed. Review the latest replies and try again.' })
    }
  }
  if (overlap.mode === 'merge') {
    await client.query('UPDATE document_comment_messages SET thread_id = $1 WHERE thread_id = ANY($2::text[])', [target, ids])
  }
  await client.query('DELETE FROM document_comments WHERE document_id = $1 AND id = ANY($2::text[])', [documentId, ids])
}

export function createCommentRepository(
  db: Database,
  { notifications, onCommentsChanged }: {
    notifications: NotificationRepository
    onCommentsChanged?: (documentId: string) => void
  },
): CommentRepository {
  async function loadDoc(documentId: string, client: Client = db) {
    const { rows: [doc] } = await client.query<{
      id: string
      title: string
      spaceId: string
      orgNodeId: string | null
      ownerId: string
    }>(
      `SELECT d.id, d.title, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [documentId],
    )
    if (!doc) throw new ApiProblem('documentNotFound')
    return doc
  }

  async function queryThreads(client: Client, documentId: string, policy: Policy, threadId?: string): Promise<CommentThreadView[]> {
    const threadsRes = await client.query<{
      id: string
      documentId: string
      quoteText: string
      anchor: CommentAnchor | null
      color: string
      status: CommentStatus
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
        WHERE c.document_id = $1 AND ($2::text IS NULL OR c.id = $2)
        ORDER BY c.created_at ASC, c.id`,
      [documentId, threadId],
    )
    const msgsRes = await client.query<{
      id: string
      threadId: string
      status: CommentStatus
      authorId: string | null
      authorName: string
      body: string
      mentions: string[]
      createdAt: Date
      updatedAt: Date
    }>(
      `SELECT m.id, m.thread_id AS "threadId", c.status, m.author_id AS "authorId",
              m.author_name AS "authorName", m.body, m.mentions, m.created_at AS "createdAt", m.updated_at AS "updatedAt"
         FROM document_comment_messages m
         JOIN document_comments c ON c.id = m.thread_id
        WHERE c.document_id = $1 AND ($2::text IS NULL OR c.id = $2)
        ORDER BY m.created_at ASC, m.id`,
      [documentId, threadId],
    )

    const byThread = new Map<string, CommentMessageView[]>()
    for (const m of msgsRes.rows) {
      const list = byThread.get(m.threadId) ?? []
      list.push({
        ...policy.message(m.authorId, m.status),
        id: m.id,
        threadId: m.threadId,
        authorId: m.authorId,
        authorName: m.authorName,
        body: m.body,
        mentions: m.mentions,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })
      byThread.set(m.threadId, list)
    }

    return threadsRes.rows.map(t => ({
      ...policy.thread(t.createdBy, t.status, commentTarget(t.quoteText)),
      id: t.id,
      documentId: t.documentId,
      quoteText: t.quoteText,
      anchor: t.anchor,
      color: t.color,
      status: t.status,
      createdBy: t.createdBy,
      createdByName: t.createdByName ?? GUEST_NAME,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      messages: byThread.get(t.id) ?? [],
    }))
  }

  async function queryIndexed(where: string, params: unknown[]): Promise<IndexedCommentRecord[]> {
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
         JOIN spaces sp ON sp.id = d.space_id
         LEFT JOIN document_comment_messages m ON m.thread_id = c.id
        ${where && `WHERE ${where}`}
        GROUP BY c.id, d.id, sp.id`,
      params,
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
      // Read threads and their messages at the same committed revision.
      return readSnapshot(db, async client => {
        const doc = await loadDoc(documentId, client)
        const reader = withShareGrant(await loadReader(client, userId), share, doc)
        return queryThreads(client, documentId, commentPolicy(reader, doc))
      })
    },

    async mutate(actor, documentId, action, share) {
      const { result, added, participantIds, threadId, title } = await transaction(db, async client => {
        const doc = await loadDoc(documentId, client)
        const reader = withShareGrant(await loadReader(client, actor.id), share, doc)
        const policy = commentPolicy(reader, doc)
        if (!policy.canComment) throw new ApiProblem('forbidden')

        const threadId = action.type === 'create' ? 't_' + randomUUID() : action.threadId
        let removeEmptyDiscussion = false
        if (action.type === 'create') {
          const documentWide = commentTarget(action.quoteText) === 'document'
          if (documentWide && (action.anchor || action.overlap || action.color)) {
            throw new ApiProblem('invalidInput', { detail: 'Highlights require a quoted passage.' })
          }
          await client.query(
            `INSERT INTO document_comments (id, document_id, quote_text, anchor, color, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [threadId, documentId, documentWide ? '' : action.quoteText, action.anchor, action.color ?? 'yellow', actor.id],
          )
          if (action.overlap) await combineThreads(client, documentId, threadId, action.overlap, policy)
        } else {
          // Serialize individual operations on this thread, including replies and moderation.
          const { rows: [thread] } = await client.query<{ createdBy: string | null; status: CommentStatus; quoteText: string }>(
            'SELECT status, quote_text AS "quoteText", created_by AS "createdBy" FROM document_comments WHERE id = $1 AND document_id = $2 FOR UPDATE',
            [threadId, documentId],
          )
          if (!thread) throw new ApiProblem('notFound', { detail: 'Comment thread not found.' })
          const controls = policy.thread(thread.createdBy, thread.status, commentTarget(thread.quoteText))
          removeEmptyDiscussion = action.type === 'deleteMessage' && controls.target === 'document'
          if (thread.status === 'resolved' && action.type !== 'status' && action.type !== 'deleteThread') {
            throw new ApiProblem('conflict', { detail: 'Reopen this discussion before changing it.' })
          }
          if (action.type === 'deleteThread') {
            if (!controls.canDelete) throw new ApiProblem('forbidden')
            await client.query('DELETE FROM document_comments WHERE id = $1', [threadId])
            return { result: undefined, added: [], participantIds: [], threadId, title: doc.title }
          }
          if (action.type === 'color') {
            if (!controls.canChangeColor) throw new ApiProblem('forbidden')
            await client.query('UPDATE document_comments SET color = $2 WHERE id = $1', [threadId, action.color])
          }
          if (action.type === 'status') {
            await client.query(
              'UPDATE document_comments SET status = $2, resolved_by = $3 WHERE id = $1',
              [threadId, action.status, action.status === 'resolved' ? actor.id : null],
            )
          }
          await client.query('UPDATE document_comments SET updated_at = clock_timestamp() WHERE id = $1', [threadId])
        }

        let result: CommentThreadView | CommentMessageView | undefined
        let added: string[] = []
        let participantIds: string[] = []
        if (action.type === 'reply') {
          const { rows: participantRows } = await client.query<{ userId: string }>(
            `SELECT created_by AS "userId" FROM document_comments WHERE id = $1 AND created_by IS NOT NULL
             UNION
             SELECT author_id AS "userId" FROM document_comment_messages WHERE thread_id = $1 AND author_id IS NOT NULL`,
            [threadId],
          )
          participantIds = participantRows.map(r => r.userId)
        }
        if (action.type === 'create' || action.type === 'reply') {
          const messageId = 'm_' + randomUUID()
          added = commentMentionHandles(action.body)
          const { rows: [row] } = await client.query<{ createdAt: Date }>(
            `INSERT INTO document_comment_messages (id, thread_id, author_id, author_name, body, mentions, created_at, updated_at)
             SELECT $1, $2, $3, $4, $5, $6, ts, ts FROM (SELECT clock_timestamp() AS ts) stamp
             RETURNING created_at AS "createdAt"`,
            [messageId, threadId, actor.id, actor.name, action.body, added],
          )
          result = action.type === 'create' ? (await queryThreads(client, documentId, policy, threadId))[0] : {
            id: messageId, threadId, authorId: actor.id, authorName: actor.name,
            ...policy.message(actor.id, 'open'), body: action.body, mentions: added,
            createdAt: row.createdAt.toISOString(), updatedAt: row.createdAt.toISOString(),
          }
        } else if (action.type === 'editMessage' || action.type === 'deleteMessage') {
          const ids = [threadId, action.messageId]
          const { rows: [message] } = await client.query<{ authorId: string | null; mentions: string[] }>(
            'SELECT author_id AS "authorId", mentions FROM document_comment_messages WHERE thread_id = $1 AND id = $2',
            ids,
          )
          if (!message) throw new ApiProblem('notFound', { detail: 'Message not found in this thread.' })
          const controls = policy.message(message.authorId, 'open')
          if (action.type === 'deleteMessage') {
            if (!controls.canDelete) throw new ApiProblem('forbidden')
            await client.query('DELETE FROM document_comment_messages WHERE thread_id = $1 AND id = $2', ids)
            // An empty passage still has a highlight. An empty document discussion has no content.
            if (removeEmptyDiscussion) {
              await client.query(
                'DELETE FROM document_comments WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM document_comment_messages WHERE thread_id = $1)',
                [threadId],
              )
            }
          } else {
            if (!controls.canEdit) throw new ApiProblem('forbidden')
            const handles = commentMentionHandles(action.body)
            const prior = new Set(message.mentions.map(handle => handle.toLowerCase()))
            added = handles.filter(handle => !prior.has(handle.toLowerCase()))
            await client.query(
              'UPDATE document_comment_messages SET body = $3, mentions = $4, updated_at = clock_timestamp() WHERE thread_id = $1 AND id = $2',
              [...ids, action.body, handles],
            )
          }
        }
        return { result, added, participantIds, threadId, title: doc.title }
      })

      onCommentsChanged?.(documentId)
      const mentionedIds = added.length && 'body' in action
        ? await notifications.notifyMentions({
            handles: added,
            actorId: actor.id,
            actorName: actor.name,
            documentId,
            documentTitle: title,
            threadId,
            snippet: action.body,
          }).catch(() => [] as string[])
        : []
      if (action.type === 'create' || action.type === 'reply') {
        await notifications.notifyCommentActivity({
          kind: action.type === 'create' ? 'comment' : 'reply',
          actorId: actor.id,
          actorName: actor.name,
          documentId,
          documentTitle: title,
          threadId,
          snippet: action.body,
          participantIds,
          excludeUserIds: mentionedIds,
        }).catch(() => undefined)
      }
      return result
    },

    listAllForIndex() {
      return queryIndexed('', [])
    },

    listForDocumentIndex(documentId) {
      return queryIndexed('c.document_id = $1', [documentId])
    },

    listForSpaceIndex(spaceId) {
      return queryIndexed('d.space_id = $1', [spaceId])
    },
  }
}
