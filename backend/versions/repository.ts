import { diffLines } from 'diff'
import type { DocumentVersionDetail, DocumentVersionSummary, VersionDiffLine, VersionDiffResponse } from '#shared/documents.ts'
import { countWords } from '#shared/markdown.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import type { Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { onDocument } from '../access/policy.ts'
import type { ResolvedShareGrant } from '../shares/repository.ts'

export interface VersionRepository {
  list(userId: string | null, documentId: string, share?: ResolvedShareGrant | null): Promise<DocumentVersionSummary[]>
  get(userId: string | null, documentId: string, versionId: string, share?: ResolvedShareGrant | null): Promise<DocumentVersionDetail>
  createNamed(userId: string, documentId: string, input: { label: string; description?: string; markdown?: string; title?: string }): Promise<DocumentVersionSummary>
  diff(userId: string | null, documentId: string, fromId: string | null, toId: string | null, share?: ResolvedShareGrant | null): Promise<VersionDiffResponse>
  restore(userId: string, documentId: string, versionId: string, auditActor?: AuditActor): Promise<{ restoredVersion: DocumentVersionSummary; yjsEpoch: number }>
}

export function createVersionRepository(
  db: Database,
  hooks: { onRestored?: (docId: string, yjsEpoch: number) => void } = {},
): VersionRepository {
  async function loadDoc(documentId: string) {
    const { rows: [doc] } = await db.query<{
      id: string
      spaceId: string
      orgNodeId: string | null
      ownerId: string
      title: string
      markdown: string
      yjsState: Buffer | null
    }>(
      `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId",
              d.owner_id AS "ownerId", d.title, d.markdown, d.yjs_state AS "yjsState"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [documentId],
    )
    if (!doc) throw new ApiProblem('documentNotFound')
    return doc
  }

  async function loadVersionRow(documentId: string, versionId: string): Promise<DocumentVersionDetail> {
    const { rows: [r] } = await db.query<{
      id: string
      documentId: string
      versionNumber: number
      title: string
      markdown: string
      label: string | null
      description: string | null
      isNamed: boolean
      changeSummary: string | null
      wordCount: number
      createdBy: string | null
      createdByName: string | null
      createdAt: Date
    }>(
      `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
              v.title, v.markdown, v.label, v.description, v.is_named AS "isNamed",
              v.change_summary AS "changeSummary", v.word_count AS "wordCount",
              v.created_by AS "createdBy", u.name AS "createdByName", v.created_at AS "createdAt"
         FROM document_versions v
         LEFT JOIN users u ON u.id = v.created_by
        WHERE v.id = $1 AND v.document_id = $2`,
      [versionId, documentId],
    )
    if (!r) throw new ApiProblem('versionNotFound')
    return {
      ...r,
      createdByName: r.createdByName ?? 'System',
      createdAt: r.createdAt.toISOString(),
    }
  }

  return {
    async list(userId, documentId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorize(reader, 'doc.read', onDocument(doc), { ownerId: doc.ownerId })
      authorize(reader, 'doc.review', onDocument(doc), { ownerId: doc.ownerId })
      const { rows } = await db.query<{
        id: string
        documentId: string
        versionNumber: number
        title: string
        label: string | null
        description: string | null
        isNamed: boolean
        changeSummary: string | null
        wordCount: number
        createdBy: string | null
        createdByName: string | null
        createdAt: Date
      }>(
        `SELECT v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
                v.title, v.label, v.description, v.is_named AS "isNamed",
                v.change_summary AS "changeSummary", v.word_count AS "wordCount",
                v.created_by AS "createdBy", u.name AS "createdByName", v.created_at AS "createdAt"
           FROM document_versions v
           LEFT JOIN users u ON u.id = v.created_by
          WHERE v.document_id = $1
          ORDER BY v.version_number DESC
          LIMIT 200`,
        [documentId],
      )
      return rows.map(r => ({
        ...r,
        createdByName: r.createdByName ?? 'System',
        createdAt: r.createdAt.toISOString(),
      }))
    },

    async get(userId, documentId, versionId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorize(reader, 'doc.read', onDocument(doc), { ownerId: doc.ownerId })
      authorize(reader, 'doc.review', onDocument(doc), { ownerId: doc.ownerId })
      return loadVersionRow(documentId, versionId)
    },

    async createNamed(userId, documentId, input) {
      return transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const { rows: [doc] } = await client.query<{
          id: string
          spaceId: string
          orgNodeId: string | null
          ownerId: string
          title: string
          markdown: string
          yjsState: Buffer | null
        }>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId",
                  d.owner_id AS "ownerId", d.title, d.markdown, d.yjs_state AS "yjsState"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1 AND d.trashed_at IS NULL
              FOR UPDATE OF d`,
          [documentId],
        )
        if (!doc) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.write', onDocument(doc), { ownerId: doc.ownerId })

        const title = input.title?.trim() || doc.title
        const markdown = input.markdown ?? doc.markdown
        const words = countWords(markdown)

        const { rows: [latest] } = await client.query<{ maxNum: number }>(
          'SELECT COALESCE(MAX(version_number), 0) AS "maxNum" FROM document_versions WHERE document_id = $1',
          [documentId],
        )
        const nextNum = latest.maxNum + 1
        const { rows: [inserted] } = await client.query<{ id: string; createdAt: Date }>(
          `INSERT INTO document_versions (document_id, version_number, title, markdown, yjs_state, label, description, is_named, change_summary, word_count, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, $10)
           RETURNING id, created_at AS "createdAt"`,
          [
            documentId,
            nextNum,
            title,
            markdown,
            doc.yjsState,
            input.label.trim(),
            input.description?.trim() || null,
            `Named version: ${input.label.trim()}`,
            words,
            userId,
          ],
        )
        const { rows: [author] } = await client.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [userId])
        return {
          id: inserted.id,
          documentId,
          versionNumber: nextNum,
          title,
          label: input.label.trim(),
          description: input.description?.trim() || null,
          isNamed: true,
          changeSummary: `Named version: ${input.label.trim()}`,
          wordCount: words,
          createdBy: userId,
          createdByName: author?.name ?? 'User',
          createdAt: inserted.createdAt.toISOString(),
        }
      })
    },

    async diff(userId, documentId, fromId, toId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorize(reader, 'doc.read', onDocument(doc), { ownerId: doc.ownerId })
      authorize(reader, 'doc.review', onDocument(doc), { ownerId: doc.ownerId })

      const [fromVer, toVer] = await Promise.all([
        fromId ? loadVersionRow(documentId, fromId) : Promise.resolve(null),
        toId ? loadVersionRow(documentId, toId) : Promise.resolve(null),
      ])

      const oldText = fromVer?.markdown ?? ''
      const newText = toVer ? toVer.markdown : doc.markdown

      // Cap Myers edit distance so huge dissimilar docs cannot freeze the Node.js event loop.
      const parts = diffLines(oldText, newText, { maxEditLength: 20_000 })
      const lines: VersionDiffLine[] = []
      let oldLine = 1
      let newLine = 1
      let additions = 0
      let deletions = 0

      if (!parts) {
        const oldLines = oldText ? oldText.replace(/\r\n/g, '\n').split('\n') : []
        const newLines = newText ? newText.replace(/\r\n/g, '\n').split('\n') : []
        deletions = oldLines.length
        additions = newLines.length
        lines.push({
          type: 'context',
          content: `[Diff too large to compute line-by-line (${oldLines.length} old lines vs ${newLines.length} new lines)]`,
          oldLine: null,
          newLine: null,
        })
      } else {
        for (const part of parts) {
          const rawLines = part.value.replace(/\r\n/g, '\n').split('\n')
          if (rawLines.at(-1) === '') rawLines.pop()
          for (const content of rawLines) {
            if (part.added) {
              additions += 1
              lines.push({ type: 'added', content, oldLine: null, newLine: newLine++ })
            } else if (part.removed) {
              deletions += 1
              lines.push({ type: 'removed', content, oldLine: oldLine++, newLine: null })
            } else {
              lines.push({ type: 'context', content, oldLine: oldLine++, newLine: newLine++ })
            }
          }
        }
      }

      return {
        fromVersion: fromVer,
        toVersion: toVer ?? { versionNumber: 0, title: doc.title, label: 'Current draft' },
        additions,
        deletions,
        lines,
      }
    },

    async restore(userId, documentId, versionId, auditActor) {
      const target = await this.get(userId, documentId, versionId)
      const words = countWords(target.markdown)

      const { restoredVersion, yjsEpoch } = await transaction(db, async client => {
        const reader = await loadReader(client, userId)
        const { rows: [doc] } = await client.query<{
          id: string
          spaceId: string
          orgNodeId: string | null
          ownerId: string
        }>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1 AND d.trashed_at IS NULL
              FOR UPDATE OF d`,
          [documentId],
        )
        if (!doc) throw new ApiProblem('documentNotFound')
        authorize(reader, 'doc.version.restore', onDocument(doc), { ownerId: doc.ownerId })

        const { rows: [latest] } = await client.query<{ maxNum: number }>(
          'SELECT COALESCE(MAX(version_number), 0) AS "maxNum" FROM document_versions WHERE document_id = $1',
          [documentId],
        )
        const nextNum = latest.maxNum + 1
        const summary = `Restored from v${target.versionNumber}${target.label ? ` (${target.label})` : ''}`

        // Atomically restore markdown, clear stale yjs_state, and bump yjs_epoch in one transaction.
        const { rows: [updatedDoc] } = await client.query<{ yjsEpoch: number }>(
          `UPDATE documents
              SET title = $2,
                  markdown = $3,
                  word_count = $4,
                  yjs_state = NULL,
                  yjs_epoch = yjs_epoch + 1,
                  updated_by = $5,
                  updated_at = now()
            WHERE id = $1
            RETURNING yjs_epoch AS "yjsEpoch"`,
          [documentId, target.title, target.markdown, words, userId],
        )

        const { rows: [inserted] } = await client.query<{ id: string; createdAt: Date }>(
          `INSERT INTO document_versions (document_id, version_number, title, markdown, change_summary, word_count, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, created_at AS "createdAt"`,
          [documentId, nextNum, target.title, target.markdown, summary, words, userId],
        )
        const { rows: [author] } = await client.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [userId])
        await writeAudit(client, auditActor ?? { type: 'user', userId }, {
          action: 'document.version_restore',
          targetType: 'Document',
          targetId: documentId,
          after: { restoredFromVersion: target.versionNumber, newVersion: nextNum, yjsEpoch: updatedDoc.yjsEpoch },
        })
        return {
          yjsEpoch: updatedDoc.yjsEpoch,
          restoredVersion: {
            id: inserted.id,
            documentId,
            versionNumber: nextNum,
            title: target.title,
            label: null,
            description: null,
            isNamed: false,
            changeSummary: summary,
            wordCount: words,
            createdBy: userId,
            createdByName: author?.name ?? 'User',
            createdAt: inserted.createdAt.toISOString(),
          },
        }
      })

      hooks.onRestored?.(documentId, yjsEpoch)
      return { restoredVersion, yjsEpoch }
    },
  }
}
