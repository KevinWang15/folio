import { diffLines } from 'diff'
import type { DocumentVersionDetail, DocumentVersionSummary, VersionDiffLine, VersionDiffResponse } from '#shared/documents.ts'
import { countWords } from '#shared/markdown.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import { UNKNOWN_USER_NAME } from '../auth/accounts.ts'
import type { Client, Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize, authorizeReview } from '../access/authorize.ts'
import type { DocTarget } from '../access/documentScope.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { onDocument } from '../access/policy.ts'
import type { ResolvedShareGrant } from '../shares/repository.ts'

export interface VersionRepository {
  list(userId: string | null, documentId: string, share?: ResolvedShareGrant | null): Promise<DocumentVersionSummary[]>
  get(userId: string | null, documentId: string, versionId: string, share?: ResolvedShareGrant | null): Promise<DocumentVersionDetail>
  createNamed(userId: string, documentId: string, input: { label: string; description?: string }, share?: ResolvedShareGrant | null): Promise<DocumentVersionSummary>
  diff(userId: string | null, documentId: string, fromId: string | null, toId: string | null, share?: ResolvedShareGrant | null): Promise<VersionDiffResponse>
  restore(userId: string, documentId: string, versionId: string, auditActor: AuditActor, share?: ResolvedShareGrant | null): Promise<{ restoredVersion: DocumentVersionSummary; yjsEpoch: number }>
}

/** A version's summary columns, for `document_versions v LEFT JOIN users u ON u.id = v.created_by`. */
const VERSION_COLUMNS = `v.id, v.document_id AS "documentId", v.version_number AS "versionNumber",
       v.title, v.label, v.description, v.is_named AS "isNamed",
       v.change_summary AS "changeSummary", v.word_count AS "wordCount",
       v.created_by AS "createdBy", u.name AS "createdByName", v.created_at AS "createdAt"`

interface VersionRow extends Omit<DocumentVersionSummary, 'createdByName' | 'createdAt'> {
  createdByName: string | null
  createdAt: Date
}

function toVersion<Row extends VersionRow>({ createdByName, createdAt, ...row }: Row) {
  return { ...row, createdByName: createdByName ?? UNKNOWN_USER_NAME, createdAt: createdAt.toISOString() }
}

/** A new version of a document. Versions with a label are named versions. */
export interface NewVersion {
  title: string
  markdown: string
  wordCount: number
  createdBy: string | null
  changeSummary: string | null
  yjsState?: Buffer | null
  label?: string
  description?: string | null
}

/**
 * Inserts the next version of a document and returns its summary. The caller holds the document's
 * row lock, or created the document in the same transaction, so version numbers can't race.
 */
export async function insertVersion(client: Client, documentId: string, version: NewVersion): Promise<DocumentVersionSummary> {
  const { rows: [row] } = await client.query<VersionRow>(
    `WITH v AS (
       INSERT INTO document_versions (document_id, version_number, title, markdown, yjs_state, label, description,
                                      is_named, change_summary, word_count, created_by)
       VALUES ($1, (SELECT COALESCE(MAX(version_number), 0) + 1 FROM document_versions WHERE document_id = $1),
               $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *
     )
     SELECT ${VERSION_COLUMNS} FROM v LEFT JOIN users u ON u.id = v.created_by`,
    [
      documentId, version.title, version.markdown, version.yjsState ?? null, version.label ?? null,
      version.description ?? null, version.label !== undefined, version.changeSummary, version.wordCount, version.createdBy,
    ],
  )
  return toVersion(row)
}

export function createVersionRepository(
  db: Database,
  hooks: { onRestored?: (docId: string) => void } = {},
): VersionRepository {
  async function loadDoc(documentId: string) {
    const { rows: [doc] } = await db.query<{
      id: string
      spaceId: string
      orgNodeId: string | null
      ownerId: string
      title: string
      markdown: string
    }>(
      `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId",
              d.owner_id AS "ownerId", d.title, d.markdown
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [documentId],
    )
    if (!doc) throw new ApiProblem('documentNotFound')
    return doc
  }

  async function loadVersion(documentId: string, versionId: string): Promise<DocumentVersionDetail> {
    const { rows: [row] } = await db.query<VersionRow & { markdown: string }>(
      `SELECT ${VERSION_COLUMNS}, v.markdown
         FROM document_versions v
         LEFT JOIN users u ON u.id = v.created_by
        WHERE v.id = $1 AND v.document_id = $2`,
      [versionId, documentId],
    )
    if (!row) throw new ApiProblem('versionNotFound')
    return toVersion(row)
  }

  return {
    async list(userId, documentId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      const { rows } = await db.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS}
           FROM document_versions v
           LEFT JOIN users u ON u.id = v.created_by
          WHERE v.document_id = $1
          ORDER BY v.version_number DESC
          LIMIT 200`,
        [documentId],
      )
      return rows.map(toVersion)
    },

    async get(userId, documentId, versionId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)
      return loadVersion(documentId, versionId)
    },

    async createNamed(userId, documentId, input, share = null) {
      return transaction(db, async client => {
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
        const reader = withShareGrant(await loadReader(client, userId), share, doc)
        authorizeReview(reader, doc)
        authorize(reader, 'doc.write', onDocument(doc), { ownerId: doc.ownerId })

        const label = input.label.trim()
        return insertVersion(client, documentId, {
          title: doc.title,
          markdown: doc.markdown,
          yjsState: doc.yjsState,
          wordCount: countWords(doc.markdown),
          createdBy: userId,
          label,
          description: input.description?.trim() || null,
          changeSummary: `Named version: ${label}`,
        })
      })
    },

    async diff(userId, documentId, fromId, toId, share = null) {
      const doc = await loadDoc(documentId)
      const reader = withShareGrant(await loadReader(db, userId), share, doc)
      authorizeReview(reader, doc)

      const [fromVer, toVer] = await Promise.all([
        fromId ? loadVersion(documentId, fromId) : Promise.resolve(null),
        toId ? loadVersion(documentId, toId) : Promise.resolve(null),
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

    async restore(userId, documentId, versionId, auditActor, share = null) {
      const target = await this.get(userId, documentId, versionId, share)
      const words = countWords(target.markdown)

      const { restoredVersion, yjsEpoch } = await transaction(db, async client => {
        const { rows: [doc] } = await client.query<DocTarget>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1 AND d.trashed_at IS NULL
              FOR UPDATE OF d`,
          [documentId],
        )
        if (!doc) throw new ApiProblem('documentNotFound')
        const reader = withShareGrant(await loadReader(client, userId), share, doc)
        authorizeReview(reader, doc)
        authorize(reader, 'doc.version.restore', onDocument(doc), { ownerId: doc.ownerId })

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

        const restoredVersion = await insertVersion(client, documentId, {
          title: target.title, markdown: target.markdown, wordCount: words, createdBy: userId, changeSummary: summary,
        })
        await writeAudit(client, auditActor, {
          action: 'document.version_restore',
          targetType: 'Document',
          targetId: documentId,
          after: { restoredFromVersion: target.versionNumber, newVersion: restoredVersion.versionNumber, yjsEpoch: updatedDoc.yjsEpoch },
        })
        return { restoredVersion, yjsEpoch: updatedDoc.yjsEpoch }
      })

      hooks.onRestored?.(documentId)
      return { restoredVersion, yjsEpoch }
    },
  }
}
