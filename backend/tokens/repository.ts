import type { User } from '#shared/session.ts'
import type {
  CreateTokenRequest,
  CreatedTokenResponse,
  TokenPermissions,
  TokenSummary,
  UpdateTokenRequest,
} from '#shared/tokens.ts'
import { USER_COLUMNS, toUser, type UserRow } from '../auth/accounts.ts'
import { isPgError, type Client, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { hashToken, newSecret } from './secret.ts'

const MAX_TOKENS_PER_USER = 50

interface TokenHolder {
  tokenId: string
  user: User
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
  pruneExpired(): Promise<number>
}

interface SummaryRow {
  id: string
  name: string
  description: string
  prefix: string
  permissions: TokenPermissions
  expiresAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
}

const SUMMARY_COLUMNS = `id, name, description, prefix, permissions, expires_at AS "expiresAt",
       last_used_at AS "lastUsedAt", created_at AS "createdAt"`

function toSummary(row: SummaryRow): TokenSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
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
      const digest = hashToken(secret)
      // Single atomic CTE throttling last_used_at & users.last_active_at to once per minute.
      const { rows: [row] } = await db.query<UserRow & {
        tokenId: string
        permissions: TokenPermissions
        expiresAt: Date | null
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
         SELECT m.token_id AS "tokenId", m.permissions, m.expires_at AS "expiresAt", ${USER_COLUMNS}
           FROM matched m
           JOIN users u ON u.id = m.user_id
          WHERE u.disabled_at IS NULL`,
        [digest],
      )
      if (!row) return undefined
      const expired = row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()
      return {
        user: toUser(row),
        tokenId: row.tokenId,
        permissions: row.permissions,
        expiresAt: row.expiresAt,
        expired,
      }
    },

    async list(userId) {
      const { rows } = await db.query<SummaryRow>(
        `SELECT ${SUMMARY_COLUMNS}
           FROM personal_access_tokens
          WHERE user_id = $1
          ORDER BY created_at DESC`,
        [userId],
      )
      return rows.map(toSummary)
    },

    async create(userId, { name, description = '', permissions, expiresInDays }, existingClient) {
      const q = existingClient ?? db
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
          [userId, name.trim(), description.trim(), prefix, hashToken(secret), JSON.stringify(permissions), expiresAt],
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
        if (isPgError(err, 'uniqueViolation')) {
          throw new ApiProblem('duplicateName', { detail: 'You already have an access token with this name.' })
        }
        throw err
      }
    },

    async update(userId, tokenId, req, existingClient) {
      const q = existingClient ?? db
      try {
        const { rows: [row] } = await q.query<SummaryRow>(
          `UPDATE personal_access_tokens
              SET name = COALESCE($3, name),
                  description = COALESCE($4, description),
                  permissions = COALESCE($5::jsonb, permissions)
            WHERE id = $1 AND user_id = $2
            RETURNING ${SUMMARY_COLUMNS}`,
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
        if (isPgError(err, 'uniqueViolation')) {
          throw new ApiProblem('duplicateName', { detail: 'You already have an access token with this name.' })
        }
        throw err
      }
    },

    async regenerate(userId, tokenId, existingClient) {
      const q = existingClient ?? db
      const secret = newSecret()
      const prefix = secret.slice(0, 10)
      const { rows: [row] } = await q.query<SummaryRow>(
        `UPDATE personal_access_tokens
            SET prefix = $3,
                secret_hash = $4,
                last_used_at = NULL
          WHERE id = $1 AND user_id = $2
          RETURNING ${SUMMARY_COLUMNS}`,
        [tokenId, userId, prefix, hashToken(secret)],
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

    async pruneExpired() {
      const { rowCount } = await db.query(
        `DELETE FROM personal_access_tokens
          WHERE expires_at IS NOT NULL AND expires_at < now() - interval '30 days'`,
      )
      return rowCount ?? 0
    },
  }
}
