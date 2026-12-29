import { attachmentUrl } from '#shared/attachments.ts'
import type {
  CreateTokenRequest,
  CreatedTokenResponse,
  TokenPermissions,
  TokenSummary,
  UpdateTokenRequest,
} from '#shared/tokens.ts'
import type { Client, Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { SignedInUser } from '../auth/authentication.ts'
import { newSecret, secretHash } from './secret.ts'

const MAX_TOKENS_PER_USER = 50

interface TokenHolder {
  tokenId: string
  user: SignedInUser
  permissions: TokenPermissions
  expiresAt: Date | null
  expired: boolean
}

export interface TokenRepository {
  find(secret: string): Promise<TokenHolder | undefined>
  list(userId: string): Promise<TokenSummary[]>
  create(userId: string, req: CreateTokenRequest, client?: Client): Promise<CreatedTokenResponse>
  update(userId: string, tokenId: string, req: UpdateTokenRequest, client?: Client): Promise<TokenSummary | undefined>
  regenerate(userId: string, tokenId: string, client?: Client): Promise<CreatedTokenResponse | undefined>
  revoke(userId: string, tokenId: string, client?: Client): Promise<boolean>
  revokeUserTokens(userId: string, client?: Client): Promise<number>
  pruneExpired(): Promise<number>
}

function toSummary(row: {
  id: string
  name: string
  description: string
  prefix: string
  permissions: TokenPermissions
  expiresAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
}): TokenSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    prefix: row.prefix,
    permissions: row.permissions,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

export function createTokenRepository(db: Database): TokenRepository {
  return {
    async find(secret) {
      const digest = secretHash(secret)
      // Single atomic CTE throttling last_used_at & users.last_active_at to once per minute.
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
        `WITH matched AS (
           SELECT t.id AS token_id, t.user_id, t.permissions, t.expires_at, t.last_used_at
             FROM personal_access_tokens t
            WHERE t.secret_hash = $1
         ),
         touched_token AS (
           UPDATE personal_access_tokens t
              SET last_used_at = now()
             FROM matched m
            WHERE t.id = m.token_id
              AND (m.expires_at IS NULL OR m.expires_at > now())
              AND (m.last_used_at IS NULL OR m.last_used_at < now() - interval '1 minute')
         ),
         touched_user AS (
           UPDATE users u
              SET last_active_at = now()
             FROM matched m
            WHERE u.id = m.user_id
              AND (m.expires_at IS NULL OR m.expires_at > now())
              AND (u.last_active_at IS NULL OR u.last_active_at < now() - interval '1 minute')
         )
         SELECT m.token_id AS "tokenId", m.permissions, m.expires_at AS "expiresAt",
                u.id AS "userId", u.name, u.username, u.email, u.given_name AS "givenName", u.avatar_id AS "avatarId"
           FROM matched m
           JOIN users u ON u.id = m.user_id
          WHERE u.disabled_at IS NULL`,
        [digest],
      )
      if (!row) return undefined
      const expired = row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()
      return {
        user: {
          id: row.userId,
          name: row.name,
          username: row.username,
          email: row.email,
          givenName: row.givenName,
          ...(row.avatarId && { avatar: attachmentUrl(row.avatarId) }),
        },
        tokenId: row.tokenId,
        permissions: row.permissions ?? {},
        expiresAt: row.expiresAt,
        expired,
      }
    },

    async list(userId) {
      const { rows } = await db.query<{
        id: string
        name: string
        description: string
        prefix: string
        permissions: TokenPermissions
        expiresAt: Date | null
        lastUsedAt: Date | null
        createdAt: Date
      }>(
        `SELECT id, name, description, prefix, permissions, expires_at AS "expiresAt",
                last_used_at AS "lastUsedAt", created_at AS "createdAt"
           FROM personal_access_tokens
          WHERE user_id = $1
          ORDER BY created_at DESC`,
        [userId],
      )
      return rows.map(toSummary)
    },

    async create(userId, { name, description = '', permissions, expiresInDays }, existingClient) {
      const q = existingClient ?? db
      if (Object.keys(permissions).length === 0) {
        throw new ApiProblem('invalidInput', { detail: 'Select at least one permission scope.' })
      }
      const { rows: [cnt] } = await q.query<{ count: string }>(
        'SELECT count(*)::text FROM personal_access_tokens WHERE user_id = $1',
        [userId],
      )
      if (Number(cnt?.count ?? 0) >= MAX_TOKENS_PER_USER) {
        throw new ApiProblem('conflict', { detail: `Maximum of ${MAX_TOKENS_PER_USER} access tokens per user reached.` })
      }
      const secret = newSecret()
      const prefix = secret.slice(0, 10)
      const expiresAt = expiresInDays && expiresInDays > 0
        ? new Date(Date.now() + expiresInDays * 86_400_000)
        : null
      try {
        const { rows: [row] } = await q.query<{ id: string; createdAt: Date }>(
          `INSERT INTO personal_access_tokens (user_id, name, description, prefix, secret_hash, permissions, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           RETURNING id, created_at AS "createdAt"`,
          [userId, name.trim(), description.trim(), prefix, secretHash(secret), JSON.stringify(permissions), expiresAt],
        )
        return {
          token: {
            id: row.id,
            name: name.trim(),
            description: description.trim(),
            prefix,
            permissions,
            expiresAt: expiresAt?.toISOString() ?? null,
            lastUsedAt: null,
            createdAt: row.createdAt.toISOString(),
          },
          secret,
        }
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw new ApiProblem('duplicateName', { detail: 'You already have an access token with this name.' })
        }
        throw err
      }
    },

    async update(userId, tokenId, req, existingClient) {
      const q = existingClient ?? db
      if (req.permissions !== undefined && Object.keys(req.permissions).length === 0) {
        throw new ApiProblem('invalidInput', { detail: 'Select at least one permission scope.' })
      }
      try {
        const { rows: [row] } = await q.query<{
          id: string
          name: string
          description: string
          prefix: string
          permissions: TokenPermissions
          expiresAt: Date | null
          lastUsedAt: Date | null
          createdAt: Date
        }>(
          `UPDATE personal_access_tokens
              SET name = COALESCE($3, name),
                  description = COALESCE($4, description),
                  permissions = COALESCE($5::jsonb, permissions)
            WHERE id = $1 AND user_id = $2
            RETURNING id, name, description, prefix, permissions, expires_at AS "expiresAt",
                      last_used_at AS "lastUsedAt", created_at AS "createdAt"`,
          [
            tokenId,
            userId,
            req.name?.trim() ?? null,
            req.description !== undefined ? req.description.trim() : null,
            req.permissions !== undefined ? JSON.stringify(req.permissions) : null,
          ],
        )
        return row ? toSummary(row) : undefined
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw new ApiProblem('duplicateName', { detail: 'You already have an access token with this name.' })
        }
        throw err
      }
    },

    async regenerate(userId, tokenId, existingClient) {
      const q = existingClient ?? db
      const secret = newSecret()
      const prefix = secret.slice(0, 10)
      const { rows: [row] } = await q.query<{
        id: string
        name: string
        description: string
        prefix: string
        permissions: TokenPermissions
        expiresAt: Date | null
        lastUsedAt: Date | null
        createdAt: Date
      }>(
        `UPDATE personal_access_tokens
            SET prefix = $3,
                secret_hash = $4,
                last_used_at = NULL
          WHERE id = $1 AND user_id = $2
          RETURNING id, name, description, prefix, permissions, expires_at AS "expiresAt",
                    last_used_at AS "lastUsedAt", created_at AS "createdAt"`,
        [tokenId, userId, prefix, secretHash(secret)],
      )
      // Sessions made from the old secret end with it.
      if (row) await q.query('DELETE FROM sessions WHERE token_id = $1', [tokenId])
      return row ? { token: toSummary(row), secret } : undefined
    },

    async revoke(userId, tokenId, existingClient) {
      const q = existingClient ?? db
      const { rowCount } = await q.query(
        'DELETE FROM personal_access_tokens WHERE id = $1 AND user_id = $2',
        [tokenId, userId],
      )
      return (rowCount ?? 0) > 0
    },

    async revokeUserTokens(userId, existingClient) {
      const q = existingClient ?? db
      const { rowCount } = await q.query('DELETE FROM personal_access_tokens WHERE user_id = $1', [userId])
      return rowCount ?? 0
    },

    async pruneExpired() {
      const { rowCount } = await db.query(
        `DELETE FROM personal_access_tokens
          WHERE expires_at IS NOT NULL AND expires_at < now() - interval '30 days'`,
      )
      return rowCount ?? 0
    },
  }
}
