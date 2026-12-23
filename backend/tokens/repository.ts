import { attachmentUrl } from '#shared/notifications.ts'
import type { CreateTokenRequest, CreatedTokenResponse, TokenPermissions, TokenSummary } from '#shared/tokens.ts'
import type { Database } from '../db.ts'
import type { SignedInUser } from '../auth/authentication.ts'
import { newSecret, secretHash } from './secret.ts'

export interface TokenHolder {
  user: SignedInUser
  permissions: TokenPermissions
  expired: boolean
}

export interface TokenRepository {
  find(secret: string): Promise<TokenHolder | undefined>
  list(userId: string): Promise<TokenSummary[]>
  create(userId: string, req: CreateTokenRequest): Promise<CreatedTokenResponse>
  revoke(userId: string, tokenId: string): Promise<boolean>
}

export function createTokenRepository(db: Database): TokenRepository {
  return {
    async find(secret) {
      const digest = secretHash(secret)
      const { rows: [row] } = await db.query<{
        tokenId: string
        permissions: TokenPermissions
        expiresAt: Date | null
        userId: string
        name: string
        username: string
        email: string | null
        givenName: string | null
        avatarId: string | null
      }>(
        `SELECT t.id AS "tokenId", t.permissions, t.expires_at AS "expiresAt",
                u.id AS "userId", u.name, u.username, u.email, u.given_name AS "givenName", u.avatar_id AS "avatarId"
           FROM personal_access_tokens t
           JOIN users u ON u.id = t.user_id
          WHERE t.secret_hash = $1`,
        [digest],
      )
      if (!row) return undefined
      const expired = row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()
      if (!expired) {
        await db.query('UPDATE personal_access_tokens SET last_used_at = now() WHERE id = $1', [row.tokenId])
      }
      return {
        user: {
          id: row.userId,
          name: row.name,
          username: row.username,
          email: row.email,
          givenName: row.givenName,
          ...(row.avatarId && { avatar: attachmentUrl(row.avatarId) }),
        },
        permissions: row.permissions ?? {},
        expired,
      }
    },

    async list(userId) {
      const { rows } = await db.query<{
        id: string
        name: string
        prefix: string
        permissions: TokenPermissions
        expiresAt: Date | null
        lastUsedAt: Date | null
        createdAt: Date
      }>(
        `SELECT id, name, prefix, permissions, expires_at AS "expiresAt",
                last_used_at AS "lastUsedAt", created_at AS "createdAt"
           FROM personal_access_tokens
          WHERE user_id = $1
          ORDER BY created_at DESC`,
        [userId],
      )
      return rows.map(row => ({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        permissions: row.permissions,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }))
    },

    async create(userId, { name, permissions, expiresInDays }) {
      const secret = newSecret()
      const prefix = secret.slice(0, 12)
      const expiresAt = expiresInDays && expiresInDays > 0
        ? new Date(Date.now() + expiresInDays * 86_400_000)
        : null
      const { rows: [row] } = await db.query<{
        id: string
        createdAt: Date
      }>(
        `INSERT INTO personal_access_tokens (user_id, name, prefix, secret_hash, permissions, expires_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING id, created_at AS "createdAt"`,
        [userId, name.trim(), prefix, secretHash(secret), JSON.stringify(permissions), expiresAt],
      )
      return {
        token: {
          id: row.id,
          name: name.trim(),
          prefix,
          permissions,
          expiresAt: expiresAt?.toISOString() ?? null,
          lastUsedAt: null,
          createdAt: row.createdAt.toISOString(),
        },
        secret,
      }
    },

    async revoke(userId, tokenId) {
      const { rowCount } = await db.query(
        'DELETE FROM personal_access_tokens WHERE id = $1 AND user_id = $2',
        [tokenId, userId],
      )
      return (rowCount ?? 0) > 0
    },
  }
}
