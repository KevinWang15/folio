import { createHash, randomBytes } from 'node:crypto'
import { isUuid } from '#shared/ids.ts'
import { cookieNames } from '../auth/authentication.ts'
import type { CreatedShareLinkResponse, CreateShareLinkRequest, SharingRole, ShareLinkScope, ShareLinkView } from '#shared/documents.ts'
import type { Client, Database } from '../db.ts'
import { writeAudit, type AuditActor } from '../audit.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import { checkDocumentGrant } from '../access/documentScope.ts'
import { onDocument, sharingRole } from '../access/policy.ts'
import { createPasswordRateLimiter, hashPassword, verifyPassword } from '../auth/password.ts'

export interface ResolvedShareGrant {
  id: string
  documentId: string
  role: SharingRole
  allowExport: boolean
  expiresAt: Date
  coveredIds: ReadonlySet<string>
}

interface ShareRequest {
  query: unknown
  cookies: Record<string, string | undefined>
}

interface ShareSession {
  grant: ResolvedShareGrant
  cookie?: { name: string; value: string }
}

export interface ShareRepository {
  listForDocument(userId: string, documentId: string): Promise<ShareLinkView[]>
  createForDocument(userId: string, documentId: string, req: CreateShareLinkRequest, site: string, auditActor?: AuditActor): Promise<CreatedShareLinkResponse>
  revoke(userId: string, documentId: string, shareId: string, auditActor?: AuditActor): Promise<void>
  open(token: string, options: {
    signedIn: boolean; password?: string; cookies: ShareRequest['cookies']; clientIp: string
  }): Promise<ShareSession>
  forRequest(request: ShareRequest, signedIn: boolean): Promise<ResolvedShareGrant | null>
  resume(ref: unknown, readCookie: (name: string) => string | undefined, signedIn: boolean): Promise<ResolvedShareGrant | null>
}

const hashToken = (token: string) => createHash('sha256').update(token).digest()

export function createShareRepository(
  db: Database,
  secure: boolean,
  hooks: { onShareRevoked?: (shareId: string) => void } = {},
): ShareRepository {
  const sessionName = (id: string) => cookieNames(secure).shareSession + '_' + id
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
        documentId: string
        reach: 'self' | 'subtree'
        excludedIds: string[]
        tokenPreview: string
        role: SharingRole
        accessScope: ShareLinkScope
        hasPassword: boolean
        allowExport: boolean
        expiresAt: Date | null
        revokedAt: Date | null
        createdByName: string | null
        createdAt: Date
      }>(
        `SELECT s.id, s.document_id AS "documentId",
                s.document_reach AS reach, s.excluded_ids AS "excludedIds",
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
        reach: r.reach,
        excludedIds: r.excludedIds,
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
      const { permissions } = sharingRole(req.role)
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
               document_reach, excluded_ids)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             RETURNING id, created_at AS "createdAt"`,
            [documentId, hashToken(token), tokenPreview, req.role, req.accessScope, passwordHash, req.allowExport ?? true, expiresAt, userId,
              req.reach ?? 'self', req.excludedIds ?? []],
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
              reach: req.reach ?? 'self',
              excludedIds: req.excludedIds ?? [],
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
          await client.query('DELETE FROM share_sessions WHERE link_id = $1', [shareId])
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

    // The secret link and optional password are exchanged only at this endpoint.
    // A session identifies one link. It stores no permissions or cached page list.
    async open(token, { signedIn, password, cookies, clientIp }) {
      const { rows: [link] } = await db.query<{ id: string; accessScope: ShareLinkScope; passwordHash: string | null }>(
        `SELECT id, access_scope AS "accessScope", password_hash AS "passwordHash"
           FROM share_links WHERE token_hash = $1 AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > now())`, [hashToken(token)],
      )
      if (!link) throw new ApiProblem('shareNotFound')
      if (link.accessScope === 'signed_in' && !signedIn) throw new ApiProblem('signInRequired')
      const existing = await this.resume(link.id, name => cookies[name], signedIn)
      if (existing) return { grant: existing }
      if (link.passwordHash) {
        if (!password) throw new ApiProblem('sharePasswordRequired')
        const limitKey = `share:${link.id}`
        passwordLimiter.check(clientIp, limitKey)
        if (!await verifyPassword(password.trim(), link.passwordHash)) {
          passwordLimiter.recordFailure(clientIp, limitKey)
          throw new ApiProblem('sharePasswordInvalid')
        }
        passwordLimiter.recordSuccess(limitKey)
      }
      const value = randomBytes(32).toString('base64url')
      await db.query('DELETE FROM share_sessions WHERE expires_at <= now()')
      await db.query(
        `INSERT INTO share_sessions (link_id, credential_hash, expires_at)
         SELECT id, $2, LEAST(expires_at, now() + interval '12 hours')
           FROM share_links WHERE id = $1 AND revoked_at IS NULL`, [link.id, hashToken(value)],
      )
      const grant = await this.resume(link.id, () => value, signedIn)
      if (!grant) throw new ApiProblem('shareNotFound')
      return { grant, cookie: { name: sessionName(link.id), value } }
    },

    forRequest(request, signedIn) {
      const ref = (request.query as { shareRef?: unknown }).shareRef
      return this.resume(ref, name => request.cookies[name], signedIn)
    },

    async resume(ref, readCookie, signedIn) {
      if (typeof ref !== 'string' || !isUuid(ref)) return null
      const credential = readCookie(sessionName(ref))
      if (!credential) return null
      const { rows: [row] } = await db.query<Omit<ResolvedShareGrant, 'coveredIds'> & { coveredIds: string[] }>(
        `SELECT l.id, l.document_id AS "documentId", l.role, l.allow_export AS "allowExport",
                LEAST(l.expires_at, s.expires_at) AS "expiresAt",
                document_scope_ids(l.document_id, l.document_reach, l.excluded_ids) AS "coveredIds"
           FROM share_sessions s JOIN share_links l ON s.link_id = l.id
          WHERE s.credential_hash = $1 AND l.id = $2 AND s.expires_at > now()
            AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())
            AND (l.access_scope = 'anyone' OR $3)`,
        [hashToken(credential), ref, signedIn],
      )
      return row ? { ...row, coveredIds: new Set(row.coveredIds) } : null
    },
  }
}
