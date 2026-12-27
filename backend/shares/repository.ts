import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { CreatedShareLinkResponse, CreateShareLinkRequest, ShareLinkRole, ShareLinkScope, ShareLinkView } from '#shared/documents.ts'
import type { Client, Database } from '../db.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import { checkDocumentGrant, scopedPages } from '../access/documentScope.ts'
import { can, onDocument, SHARE_ROLE_MAP } from '../access/policy.ts'
import { createPasswordRateLimiter, hashPassword, verifyPassword } from '../auth/password.ts'

export interface ResolvedShareGrant {
  id: string
  documentId: string | null
  spaceId: string | null
  role: ShareLinkRole
  allowExport: boolean
  includeReview: boolean
  expiresAt: Date | null
  coveredIds?: ReadonlySet<string>
  /** Signed proof suitable for setting in an HttpOnly share-unlock cookie (avoiding password in URLs & repeated scrypt). */
  unlockProof?: string
}

export interface ShareResolveOptions {
  signedIn: boolean
  password?: string
  unlockCookie?: string
  clientIp?: string
}

export interface ShareRepository {
  listForDocument(userId: string, documentId: string): Promise<ShareLinkView[]>
  createForDocument(userId: string, documentId: string, req: CreateShareLinkRequest, site: string, auditActor?: AuditActor): Promise<CreatedShareLinkResponse>
  revoke(userId: string, documentId: string, shareId: string, auditActor?: AuditActor): Promise<void>
  resolve(token: string, options: ShareResolveOptions): Promise<ResolvedShareGrant>
  resolveOptional(token: string | undefined, options: ShareResolveOptions): Promise<ResolvedShareGrant | null>
}

const hashToken = (token: string) => createHash('sha256').update(token).digest()

function signShareUnlock(shareId: string, passwordHash: string): string {
  const mac = createHmac('sha256', passwordHash).update(`folio-share-unlock:${shareId}`).digest('base64url')
  return `${shareId}.${mac}`
}

function verifyShareUnlock(cookieVal: string | undefined, shareId: string, passwordHash: string): boolean {
  if (!cookieVal) return false
  const expected = signShareUnlock(shareId, passwordHash)
  const a = Buffer.from(cookieVal)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createShareRepository(
  db: Database,
  hooks: { onShareRevoked?: (shareId: string) => void } = {},
): ShareRepository {
  const passwordLimiter = createPasswordRateLimiter({ maxUserFailures: 8, maxIpFailures: 40, windowMs: 15 * 60_000 })

  async function loadDocTarget(documentId: string, client: Client = db) {
    const { rows: [doc] } = await client.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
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
        reach: 'self' | 'subtree'
        excludedIds: string[]
        includeReview: boolean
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
                s.document_reach AS reach, s.excluded_ids AS "excludedIds", s.include_review AS "includeReview",
                s.token_preview AS "tokenPreview", s.role, s.access_scope AS "accessScope",
                (s.password_hash IS NOT NULL) AS "hasPassword",
                s.allow_export AS "allowExport", s.expires_at AS "expiresAt",
                s.revoked_at AS "revokedAt", u.name AS "createdByName", s.created_at AS "createdAt"
           FROM share_links s
           LEFT JOIN users u ON u.id = s.created_by
          WHERE s.document_id = $1 AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
          ORDER BY s.created_at DESC`,
        [documentId],
      )
      return rows.map(r => ({
        id: r.id,
        documentId: r.documentId,
        spaceId: r.spaceId,
        reach: r.reach,
        excludedIds: r.excludedIds,
        includeReview: r.includeReview,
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

    async createForDocument(userId, documentId, req, site, auditActor) {
      // Pre-check before spending scrypt CPU; re-verified atomically inside ACCESS_LOCK below.
      const preReader = await loadReader(db, userId)
      const preDoc = await loadDocTarget(documentId)
      const preTarget = onDocument(preDoc)
      const preCtx = { ownerId: preDoc.ownerId }
      authorize(preReader, 'doc.share', preTarget, preCtx)
      const includeReview = req.role !== 'viewer' ||
        (req.includeReview ?? can(preReader.tree, preReader.principal, 'doc.review', preTarget, preCtx))
      const permissions = SHARE_ROLE_MAP[req.role].permissions.filter(p => includeReview || p.capability !== 'doc.review')
      for (const perm of permissions) {
        authorize(preReader, perm.capability, preTarget, preCtx)
      }

      let rawPassword: string | null = null
      if (req.password !== undefined && req.password !== null && req.password !== '') {
        const trimmed = req.password.trim()
        if (trimmed.length < 8) {
          throw new ApiProblem('invalidInput', { detail: 'Share link password must be at least 8 non-whitespace characters.' })
        }
        rawPassword = trimmed
      }
      const token = randomBytes(24).toString('base64url')
      const tokenPreview = `${token.slice(0, 6)}…${token.slice(-4)}`
      const passwordHash = rawPassword ? await hashPassword(rawPassword, 8) : null
      const expiresAt = req.expiresInDays && req.expiresInDays > 0
        ? new Date(Date.now() + req.expiresInDays * 86_400_000)
        : null

      return withAccessLock(
        db,
        async client => {
          const reader = await loadReader(client, userId)
          await checkDocumentGrant(client, reader, documentId, req, 'doc.share', permissions)

          const { rows: [row] } = await client.query<{ id: string; createdAt: Date }>(
            `INSERT INTO share_links (document_id, token_hash, token_preview, role, access_scope, password_hash, allow_export, expires_at, created_by,
               document_reach, excluded_ids, include_review)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING id, created_at AS "createdAt"`,
            [documentId, hashToken(token), tokenPreview, req.role, req.accessScope, passwordHash, req.allowExport ?? true, expiresAt, userId,
              req.reach ?? 'self', req.excludedIds ?? [], includeReview],
          )
          await writeAudit(client, auditActor ?? { type: 'user', userId }, {
            action: 'document.share_create',
            targetType: 'ShareLink',
            targetId: row.id,
            after: { documentId, reach: req.reach ?? 'self', excludedIds: req.excludedIds ?? [], role: req.role, accessScope: req.accessScope, hasPassword: passwordHash !== null },
          })
          const { rows: [creator] } = await client.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [userId])
          return {
            link: {
              id: row.id,
              documentId,
              spaceId: null,
              reach: req.reach ?? 'self',
              excludedIds: req.excludedIds ?? [],
              includeReview,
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
        { impersonatorUserId: auditActor?.impersonatorUserId },
      )
    },

    async revoke(userId, documentId, shareId, auditActor) {
      await withAccessLock(
        db,
        async client => {
          const reader = await loadReader(client, userId)
          const doc = await loadDocTarget(documentId, client)
          authorize(reader, 'doc.share', onDocument(doc), { ownerId: doc.ownerId })
          const { rowCount } = await client.query(
            'UPDATE share_links SET revoked_at = now() WHERE id = $1 AND document_id = $2 AND revoked_at IS NULL',
            [shareId, documentId],
          )
          if (!rowCount) throw new ApiProblem('shareNotFound')
          await writeAudit(client, auditActor ?? { type: 'user', userId }, {
            action: 'document.share_revoke',
            targetType: 'ShareLink',
            targetId: shareId,
            before: { documentId },
          })
        },
        { impersonatorUserId: auditActor?.impersonatorUserId },
      )
      hooks.onShareRevoked?.(shareId)
    },

    async resolve(token, { signedIn, password, unlockCookie, clientIp = 'unknown' }) {
      const digest = hashToken(token)
      const { rows: [row] } = await db.query<{
        id: string
        documentId: string | null
        spaceId: string | null
        role: ShareLinkRole
        accessScope: ShareLinkScope
        reach: 'self' | 'subtree'
        excludedIds: string[]
        includeReview: boolean
        passwordHash: string | null
        allowExport: boolean
        expiresAt: Date | null
        revokedAt: Date | null
      }>(
        `SELECT id, document_id AS "documentId", space_id AS "spaceId",
                role, access_scope AS "accessScope", password_hash AS "passwordHash",
                document_reach AS reach, excluded_ids AS "excludedIds", include_review AS "includeReview",
                allow_export AS "allowExport", expires_at AS "expiresAt", revoked_at AS "revokedAt"
           FROM share_links
          WHERE token_hash = $1`,
        [digest],
      )
      if (!row || row.revokedAt !== null || (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())) {
        throw new ApiProblem('shareNotFound')
      }
      if (row.accessScope === 'signed_in' && !signedIn) {
        throw new ApiProblem('signInRequired')
      }
      let unlockProof: string | undefined
      if (row.passwordHash) {
        if (verifyShareUnlock(unlockCookie, row.id, row.passwordHash)) {
          unlockProof = unlockCookie
        } else {
          if (!password) throw new ApiProblem('sharePasswordRequired')
          const limitKey = `share:${row.id}`
          passwordLimiter.check(clientIp, limitKey)
          const ok = await verifyPassword(password, row.passwordHash)
          if (!ok) {
            passwordLimiter.recordFailure(clientIp, limitKey)
            throw new ApiProblem('sharePasswordInvalid')
          }
          passwordLimiter.recordSuccess(limitKey)
          unlockProof = signShareUnlock(row.id, row.passwordHash)
        }
      }
      const coveredIds = row.documentId && row.reach === 'subtree'
        ? new Set((await scopedPages(db, row.documentId, row)).map(p => p.id))
        : undefined
      return {
        id: row.id,
        coveredIds,
        expiresAt: row.expiresAt,
        includeReview: row.includeReview,
        documentId: row.documentId,
        spaceId: row.spaceId,
        role: row.role,
        allowExport: row.allowExport,
        ...(unlockProof && { unlockProof }),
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
