import { createHash, randomBytes } from 'node:crypto'
import type { CreatedShareLinkResponse, CreateShareLinkRequest, ShareLinkRole, ShareLinkScope, ShareLinkView } from '#shared/documents.ts'
import type { Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { onDocument } from '../access/policy.ts'
import { hashPassword, verifyPassword } from '../auth/password.ts'

export interface ResolvedShareGrant {
  id: string
  documentId: string | null
  spaceId: string | null
  role: ShareLinkRole
  allowExport: boolean
}

export interface ShareRepository {
  listForDocument(userId: string, documentId: string): Promise<ShareLinkView[]>
  createForDocument(userId: string, documentId: string, req: CreateShareLinkRequest, site: string): Promise<CreatedShareLinkResponse>
  revoke(userId: string, documentId: string, shareId: string): Promise<void>
  resolve(token: string, options: { signedIn: boolean; password?: string }): Promise<ResolvedShareGrant>
  resolveOptional(token: string | undefined, options: { signedIn: boolean; password?: string }): Promise<ResolvedShareGrant | null>
}

const hashToken = (token: string) => createHash('sha256').update(token).digest()

export function createShareRepository(db: Database): ShareRepository {
  async function loadDocTarget(documentId: string) {
    const { rows: [doc] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
      `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [documentId],
    )
    if (!doc) throw new ApiProblem('documentNotFound')
    return doc
  }

  return {
    async listForDocument(userId, documentId) {
      const reader = await loadReader(db, userId)
      const doc = await loadDocTarget(documentId)
      authorize(reader, 'doc.share', onDocument(doc), { ownerId: doc.ownerId })
      const { rows } = await db.query<{
        id: string
        documentId: string | null
        spaceId: string | null
        tokenPreview: string
        role: ShareLinkRole
        accessScope: ShareLinkScope
        hasPassword: boolean
        allowExport: boolean
        expiresAt: Date | null
        revokedAt: Date | null
        createdByName: string | null
        createdAt: Date
      }>(
        `SELECT s.id, s.document_id AS "documentId", s.space_id AS "spaceId",
                s.token_preview AS "tokenPreview", s.role, s.access_scope AS "accessScope",
                (s.password_hash IS NOT NULL) AS "hasPassword",
                s.allow_export AS "allowExport", s.expires_at AS "expiresAt",
                s.revoked_at AS "revokedAt", u.name AS "createdByName", s.created_at AS "createdAt"
           FROM share_links s
           LEFT JOIN users u ON u.id = s.created_by
          WHERE s.document_id = $1 AND s.revoked_at IS NULL
          ORDER BY s.created_at DESC`,
        [documentId],
      )
      return rows.map(r => ({
        id: r.id,
        documentId: r.documentId,
        spaceId: r.spaceId,
        tokenPreview: r.tokenPreview,
        role: r.role,
        accessScope: r.accessScope,
        hasPassword: r.hasPassword,
        allowExport: r.allowExport,
        expiresAt: r.expiresAt?.toISOString() ?? null,
        revokedAt: r.revokedAt?.toISOString() ?? null,
        createdByName: r.createdByName ?? 'Unknown',
        createdAt: r.createdAt.toISOString(),
      }))
    },

    async createForDocument(userId, documentId, req, site) {
      const reader = await loadReader(db, userId)
      const doc = await loadDocTarget(documentId)
      authorize(reader, 'doc.share', onDocument(doc), { ownerId: doc.ownerId })

      const token = randomBytes(24).toString('base64url')
      const tokenPreview = `${token.slice(0, 6)}…${token.slice(-4)}`
      const passwordHash = req.password?.trim() ? await hashPassword(req.password.trim(), 4) : null
      const expiresAt = req.expiresInDays && req.expiresInDays > 0
        ? new Date(Date.now() + req.expiresInDays * 86_400_000)
        : null

      const { rows: [row] } = await db.query<{ id: string; createdAt: Date }>(
        `INSERT INTO share_links (document_id, token_hash, token_preview, role, access_scope, password_hash, allow_export, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, created_at AS "createdAt"`,
        [documentId, hashToken(token), tokenPreview, req.role, req.accessScope, passwordHash, req.allowExport ?? true, expiresAt, userId],
      )
      const { rows: [creator] } = await db.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [userId])
      return {
        link: {
          id: row.id,
          documentId,
          spaceId: null,
          tokenPreview,
          role: req.role,
          accessScope: req.accessScope,
          hasPassword: passwordHash !== null,
          allowExport: req.allowExport ?? true,
          expiresAt: expiresAt?.toISOString() ?? null,
          revokedAt: null,
          createdByName: creator?.name ?? 'User',
          createdAt: row.createdAt.toISOString(),
        },
        token,
        url: `${site}/s/${token}`,
      }
    },

    async revoke(userId, documentId, shareId) {
      const reader = await loadReader(db, userId)
      const doc = await loadDocTarget(documentId)
      authorize(reader, 'doc.share', onDocument(doc), { ownerId: doc.ownerId })
      const { rowCount } = await db.query(
        'UPDATE share_links SET revoked_at = now() WHERE id = $1 AND document_id = $2 AND revoked_at IS NULL',
        [shareId, documentId],
      )
      if (!rowCount) throw new ApiProblem('shareNotFound')
    },

    async resolve(token, { signedIn, password }) {
      const { rows: [row] } = await db.query<{
        id: string
        documentId: string | null
        spaceId: string | null
        role: ShareLinkRole
        accessScope: ShareLinkScope
        passwordHash: string | null
        allowExport: boolean
        expiresAt: Date | null
        revokedAt: Date | null
      }>(
        `SELECT id, document_id AS "documentId", space_id AS "spaceId",
                role, access_scope AS "accessScope", password_hash AS "passwordHash",
                allow_export AS "allowExport", expires_at AS "expiresAt", revoked_at AS "revokedAt"
           FROM share_links
          WHERE token_hash = $1`,
        [hashToken(token)],
      )
      if (!row || row.revokedAt !== null || (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())) {
        throw new ApiProblem('shareNotFound')
      }
      if (row.accessScope === 'signed_in' && !signedIn) {
        throw new ApiProblem('signInRequired')
      }
      if (row.passwordHash) {
        if (!password) throw new ApiProblem('sharePasswordRequired')
        const ok = await verifyPassword(password, row.passwordHash)
        if (!ok) throw new ApiProblem('sharePasswordInvalid')
      }
      return {
        id: row.id,
        documentId: row.documentId,
        spaceId: row.spaceId,
        role: row.role,
        allowExport: row.allowExport,
      }
    },

    async resolveOptional(token, options) {
      if (!token) return null
      try {
        return await this.resolve(token, options)
      } catch {
        return null
      }
    },
  }
}
