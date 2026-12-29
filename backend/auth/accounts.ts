import { createHash, randomBytes } from 'node:crypto'
import { attachmentUrl } from '#shared/attachments.ts'
import type { TokenPermissions } from '#shared/tokens.ts'
import { transaction, type Client, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { SignedInUser } from './authentication.ts'
import { hashPassword, verifyAgainstDummy, verifyPassword } from './password.ts'
import { provisionAccount } from './provisioning.ts'

export interface Identity {
  tenantId: string
  objectId: string
  name: string
  username: string
  email: string | null
  givenName: string | null
  nameDerived?: boolean
}

interface SetPasswordOptions {
  userId?: string
  loginUsername?: string
  username: string
  password: string
  name?: string
  email?: string | null
  givenName?: string | null
}

interface CreateAccountOptions {
  username: string
  name: string
  email?: string | null
  givenName?: string | null
  password?: string
  orgNodeId?: string
  /** Only supplied by the server after validating a one-use email challenge. */
  signup?: { passwordHash: string }
}

/** 7-day sliding idle expiration capped at a 30-day hard absolute lifetime. */
const SESSION_IDLE_DAYS = 7
const SESSION_DAYS = 30
const SESSION_RENEW_WITHIN_DAYS = 5

interface FoundSession {
  user: SignedInUser
  actingAs?: SignedInUser
  /** Set for a session made from a personal access token: the token's current permissions. */
  token?: { id: string; permissions: TokenPermissions }
  expires: Date
  renewed: boolean
}

export interface Accounts {
  provision(identity: Identity): Promise<{ id: string; created: boolean }>
  createAccount(client: Client, options: CreateAccountOptions): Promise<{ id: string }>
  setPassword(options: SetPasswordOptions, client?: Client): Promise<{ id: string; created: boolean; loginUsername: string }>
  removePassword(userId: string, client?: Client): Promise<boolean>
  verifyUserPassword(userId: string, password: string): Promise<boolean>
  verifyUserPasswordWithHash(userId: string, password: string): Promise<{ passwordHash: string } | null>
  authenticatePassword(username: string, password: string): Promise<SignedInUser | undefined>
  authenticatePasswordWithHash(username: string, password: string): Promise<{ user: SignedInUser; passwordHash: string } | undefined>
  /** With `fromToken`, the session keeps that token's permissions and ends no later than the token. */
  startSession(userId: string, client?: Client, fromToken?: { id: string; expiresAt: Date | null }): Promise<{ token: string; expires: Date }>
  findSession(token: string, client?: Client): Promise<FoundSession | undefined>
  actAs(token: string, userId: string, client?: Client): Promise<SignedInUser | undefined>
  stopActing(token: string, client?: Client): Promise<void>
  clearActingAsIf(token: string, actingAsUserId: string): Promise<void>
  endSession(token: string, client?: Client): Promise<void>
  revokeUserSessions(userId: string, options?: { exceptToken?: string; client?: Client }): Promise<number>
  pruneSessions(): Promise<number>
}

const hashToken = (token: string) => createHash('sha256').update(token).digest()

interface AccountRow {
  id: string
  name: string
  username: string
  email: string | null
  givenName: string | null
  avatarId: string | null
}

const signedInUser = ({ id, name, username, email, givenName, avatarId }: AccountRow): SignedInUser => ({
  id,
  name,
  username,
  email,
  givenName,
  ...(avatarId && { avatar: attachmentUrl(avatarId) }),
})

export function createAccounts(db: Database): Accounts {
  async function upsertPasswordOnClient(
    client: Client,
    { userId, loginUsername, username, name, email, givenName }: SetPasswordOptions,
    passwordHash: string,
  ): Promise<{ id: string; created: boolean; loginUsername: string }> {
    const normalizedUsername = username.trim()
    const normalizedLogin = (loginUsername ?? normalizedUsername).trim()
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pw:${normalizedLogin.toLowerCase()}`])
    let targetId = userId
    let created = false

    if (!targetId) {
      const byLogin = await client.query<{ user_id: string }>(
        'SELECT user_id FROM user_passwords WHERE lower(login_username) = lower($1)',
        [normalizedLogin],
      )
      targetId = byLogin.rows[0]?.user_id
    }
    if (!targetId) {
      const byUsername = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE lower(username) = lower($1) LIMIT 1',
        [normalizedUsername],
      )
      targetId = byUsername.rows[0]?.id
    }

    if (!targetId) {
      const { rows: [inserted] } = await client.query<{ id: string }>(
        `INSERT INTO users (name, username, email, given_name)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [(name ?? normalizedUsername).trim(), normalizedUsername, email ?? null, givenName?.trim() || null],
      )
      targetId = inserted.id
      created = true
      await provisionAccount(client, targetId, normalizedUsername, 'staff')
    } else if (name !== undefined || email !== undefined || givenName !== undefined) {
      await client.query(
        `UPDATE users
            SET name = COALESCE($2, name),
                email_verified_at = CASE WHEN $3::boolean AND email IS DISTINCT FROM $4 THEN NULL ELSE email_verified_at END,
                email = CASE WHEN $3::boolean THEN $4 ELSE email END,
                given_name = CASE WHEN $5::boolean THEN $6 ELSE given_name END
          WHERE id = $1`,
        [targetId, name?.trim() || null, email !== undefined, email ?? null, givenName !== undefined, givenName?.trim() || null],
      )
    }

    try {
      await client.query(
        `INSERT INTO user_passwords (user_id, login_username, password_hash, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id) DO UPDATE
           SET login_username = CASE WHEN $4::boolean THEN excluded.login_username ELSE user_passwords.login_username END,
               password_hash = excluded.password_hash,
               updated_at = now()`,
        [targetId, normalizedLogin, passwordHash, loginUsername !== undefined],
      )
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ApiProblem('duplicateName', { detail: 'This login username is already in use.' })
      }
      throw err
    }

    return { id: targetId, created, loginUsername: normalizedLogin }
  }

  return {
    provision({ tenantId, objectId, name, username, email, givenName, nameDerived = false }) {
      const fallbackName = nameDerived || name.toLowerCase() === username.toLowerCase()
      return transaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [tenantId, objectId])

        const existing = await client.query<{ user_id: string; disabled_at: Date | null }>(
          `SELECT ui.user_id, u.disabled_at
             FROM user_identities ui
             JOIN users u ON u.id = ui.user_id
            WHERE ui.provider = 'oidc' AND ui.tenant_id = $1 AND ui.object_id = $2`,
          [tenantId, objectId],
        )
        if (existing.rows[0]) {
          if (existing.rows[0].disabled_at !== null) {
            throw new ApiProblem('forbidden', { detail: 'This account has been disabled.' })
          }
          const userId = existing.rows[0].user_id
          await client.query(
            `UPDATE user_identities
                SET last_signed_in_at = now()
              WHERE provider = 'oidc' AND tenant_id = $1 AND object_id = $2`,
            [tenantId, objectId],
          )
          await client.query(
            `UPDATE users
                SET name = CASE WHEN $6::boolean AND btrim(name) <> '' AND lower(name) <> lower(username) THEN name ELSE $2 END,
                    username = $3,
                    email = COALESCE($4, email),
                    given_name = CASE WHEN $6::boolean THEN COALESCE(given_name, $5) ELSE COALESCE($5, given_name) END,
                    last_signed_in_at = now(),
                    last_active_at = now()
              WHERE id = $1`,
            [userId, name, username, email, givenName, fallbackName],
          )
          return { id: userId, created: false }
        }

        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [tenantId, `username:${username.toLowerCase()}`])
        const preProvisioned = await client.query<{ id: string; disabled_at: Date | null; self_registered: boolean }>(
          `SELECT u.id, u.disabled_at, u.self_registered
             FROM users u
            WHERE lower(u.username) = lower($1)
              AND NOT EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id AND ui.provider = 'oidc')
            ORDER BY u.created_at ASC
            LIMIT 1`,
          [username],
        )

        if (preProvisioned.rows[0]) {
          // Only staff accounts may be linked by a matching OIDC username.
          if (preProvisioned.rows[0].self_registered) {
            throw new ApiProblem('conflict', { detail: 'This username belongs to a separate personal account.' })
          }
          if (preProvisioned.rows[0].disabled_at !== null) {
            throw new ApiProblem('forbidden', { detail: 'This account has been disabled.' })
          }
          const userId = preProvisioned.rows[0].id
          await client.query(
            `INSERT INTO user_identities (user_id, provider, tenant_id, object_id)
             VALUES ($1, 'oidc', $2, $3)`,
            [userId, tenantId, objectId],
          )
          await client.query(
            `UPDATE users
                SET name = CASE WHEN $6::boolean AND btrim(name) <> '' THEN name ELSE $2 END,
                    username = $3,
                    email = COALESCE($4, email),
                    given_name = CASE WHEN $6::boolean THEN COALESCE(given_name, $5) ELSE COALESCE($5, given_name) END,
                    last_signed_in_at = now(),
                    last_active_at = now()
              WHERE id = $1`,
            [userId, name, username, email, givenName, fallbackName],
          )
          return { id: userId, created: false }
        }

        const { rows: [created] } = await client.query<{ id: string }>(
          `INSERT INTO users (name, username, email, given_name, last_signed_in_at, last_active_at)
           VALUES ($1, $2, $3, $4, now(), now())
           RETURNING id`,
          [name, username, email, givenName],
        )
        await client.query(
          `INSERT INTO user_identities (user_id, provider, tenant_id, object_id)
           VALUES ($1, 'oidc', $2, $3)`,
          [created.id, tenantId, objectId],
        )
        await provisionAccount(client, created.id, username, 'staff')
        return { id: created.id, created: true }
      })
    },

    async createAccount(client, { username, name, email, givenName, password, orgNodeId, signup }) {
      const normalizedUsername = username.trim()
      const normalizedName = name.trim()
      if (!normalizedUsername || !normalizedName) {
        throw new ApiProblem('invalidInput', { detail: 'Name and username are required.' })
      }
      const passwordHash = signup?.passwordHash ?? (password ? await hashPassword(password) : null)
      try {
        const { rows: [inserted] } = await client.query<{ id: string }>(
          `INSERT INTO users (name, username, email, given_name, org_node_id, self_registered, email_verified_at)
           VALUES ($1, $2, $3, $4, COALESCE($5::uuid, org_root()), $6, CASE WHEN $6 THEN now() END)
           RETURNING id`,
          [normalizedName, normalizedUsername, email ?? null, givenName?.trim() || null, orgNodeId ?? null, Boolean(signup)],
        )
        await provisionAccount(client, inserted.id, normalizedUsername, signup ? 'personal' : 'staff')
        if (passwordHash) {
          await client.query(
            `INSERT INTO user_passwords (user_id, login_username, password_hash, updated_at)
             VALUES ($1, $2, $3, now())`,
            [inserted.id, normalizedUsername, passwordHash],
          )
        }
        return { id: inserted.id }
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code
        if (code === '23505') {
          throw new ApiProblem('duplicateName', { detail: 'A user with this username already exists.' })
        }
        if (code === '23503') {
          throw new ApiProblem('notFound', { detail: 'Organization node not found.' })
        }
        throw err
      }
    },

    async setPassword(options, existingClient) {
      const normalizedUsername = options.username.trim()
      const normalizedLogin = (options.loginUsername ?? normalizedUsername).trim()
      if (!normalizedUsername || !normalizedLogin) {
        throw new Error('username and loginUsername must be non-empty')
      }
      const passwordHash = await hashPassword(options.password)
      if (existingClient) {
        return upsertPasswordOnClient(existingClient, options, passwordHash)
      }
      return transaction(db, client => upsertPasswordOnClient(client, options, passwordHash))
    },

    async removePassword(userId, existingClient) {
      const q = existingClient ?? db
      const { rowCount } = await q.query('DELETE FROM user_passwords WHERE user_id = $1', [userId])
      return (rowCount ?? 0) > 0
    },

    async verifyUserPassword(userId, password) {
      return (await this.verifyUserPasswordWithHash(userId, password)) !== null
    },

    async verifyUserPasswordWithHash(userId, password) {
      const { rows: [row] } = await db.query<{ passwordHash: string }>(
        `SELECT up.password_hash AS "passwordHash"
           FROM user_passwords up
           JOIN users u ON u.id = up.user_id
          WHERE up.user_id = $1 AND u.disabled_at IS NULL`,
        [userId],
      )
      if (!row) {
        await verifyAgainstDummy(password || 'x')
        return null
      }
      const valid = await verifyPassword(password, row.passwordHash)
      return valid ? { passwordHash: row.passwordHash } : null
    },

    async authenticatePassword(login, password) {
      const found = await this.authenticatePasswordWithHash(login, password)
      if (!found) return undefined
      await Promise.all([
        db.query('UPDATE users SET last_signed_in_at = now(), last_active_at = now() WHERE id = $1', [found.user.id]),
        db.query('UPDATE user_passwords SET last_signed_in_at = now() WHERE user_id = $1', [found.user.id]),
      ])
      return found.user
    },

    async authenticatePasswordWithHash(login, password) {
      const candidate = login.trim()
      if (!candidate || !password) {
        await verifyAgainstDummy(password || 'x')
        return undefined
      }
      const { rows: [row] } = await db.query<AccountRow & { passwordHash: string }>(
        `SELECT u.id, u.name, u.username, u.email, u.given_name AS "givenName", u.avatar_id AS "avatarId",
                up.password_hash AS "passwordHash"
           FROM user_passwords up
           JOIN users u ON u.id = up.user_id
          WHERE (lower(up.login_username) = lower($1) OR lower(u.username) = lower($1)
                 OR (u.email_verified_at IS NOT NULL AND lower(u.email) = lower($1)))
            AND u.disabled_at IS NULL
          ORDER BY (lower(up.login_username) = lower($1)) DESC, (lower(u.username) = lower($1)) DESC
          LIMIT 1`,
        [candidate],
      )
      if (!row) {
        await verifyAgainstDummy(password)
        return undefined
      }
      const valid = await verifyPassword(password, row.passwordHash)
      if (!valid) return undefined
      return { user: signedInUser(row), passwordHash: row.passwordHash }
    },

    async startSession(userId, existingClient, fromToken) {
      const q = existingClient ?? db
      const token = randomBytes(32).toString('base64url')
      const { rows: [session] } = await q.query<{ expires: Date }>(
        `INSERT INTO sessions (token_hash, user_id, token_id, expires_at, absolute_expires_at)
         SELECT $1, $2, $5::uuid, LEAST(now() + make_interval(days => $3), absolute), absolute
           FROM (SELECT LEAST(now() + make_interval(days => $4), COALESCE($6::timestamptz, 'infinity')) AS absolute) limits
         RETURNING expires_at AS expires`,
        [hashToken(token), userId, SESSION_IDLE_DAYS, SESSION_DAYS, fromToken?.id ?? null, fromToken?.expiresAt ?? null],
      )
      return { token, expires: session.expires }
    },

    async findSession(token, existingClient) {
      const q = existingClient ?? db
      const { rows: [row] } = await q.query<AccountRow & {
        expires: Date
        renewedExpires: Date | null
        acting: AccountRow | null
        tokenId: string | null
        tokenPermissions: TokenPermissions | null
      }>(
        `WITH renewed AS (
           UPDATE sessions s
              SET expires_at = LEAST(now() + make_interval(days => $2), absolute_expires_at)
             FROM users u
            WHERE s.user_id = u.id
              AND u.disabled_at IS NULL
              AND s.token_hash = $1
              AND s.expires_at > now()
              AND s.absolute_expires_at > now()
              AND s.expires_at < LEAST(now() + make_interval(days => $3), s.absolute_expires_at)
            RETURNING s.expires_at
         ),
         active AS (
           UPDATE users
              SET last_active_at = now()
             FROM sessions
            WHERE sessions.user_id = users.id
              AND users.disabled_at IS NULL
              AND sessions.token_hash = $1
              AND sessions.expires_at > now()
              AND sessions.absolute_expires_at > now()
              AND (users.last_active_at IS NULL OR users.last_active_at < now() - interval '1 minute')
         )
         SELECT u.id, u.name, u.username, u.email, u.given_name AS "givenName", u.avatar_id AS "avatarId",
                COALESCE((SELECT expires_at FROM renewed), s.expires_at) AS expires,
                (SELECT expires_at FROM renewed) AS "renewedExpires",
                CASE WHEN acting.id IS NULL OR acting.disabled_at IS NOT NULL THEN NULL ELSE json_build_object(
                  'id', acting.id,
                  'name', acting.name,
                  'username', acting.username,
                  'email', acting.email,
                  'givenName', acting.given_name,
                  'avatarId', acting.avatar_id
                ) END AS acting,
                s.token_id AS "tokenId", t.permissions AS "tokenPermissions"
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN users acting ON acting.id = s.acting_as
           LEFT JOIN personal_access_tokens t ON t.id = s.token_id
          WHERE s.token_hash = $1
            AND (s.token_id IS NULL OR t.expires_at IS NULL OR t.expires_at > now())
            AND u.disabled_at IS NULL
            AND s.expires_at > now()
            AND s.absolute_expires_at > now()`,
        [hashToken(token), SESSION_IDLE_DAYS, SESSION_RENEW_WITHIN_DAYS],
      )
      if (!row) return undefined
      return {
        user: signedInUser(row),
        ...(row.acting && !row.tokenId && { actingAs: signedInUser(row.acting) }),
        ...(row.tokenId && { token: { id: row.tokenId, permissions: row.tokenPermissions ?? {} } }),
        expires: row.expires,
        renewed: row.renewedExpires !== null,
      }
    },

    async actAs(token, userId, existingClient) {
      const q = existingClient ?? db
      const { rows: [row] } = await q.query<AccountRow>(
        `UPDATE sessions s
            SET acting_as = u.id
           FROM users u
          WHERE s.token_hash = $1
            AND s.expires_at > now()
            AND s.absolute_expires_at > now()
            AND u.id = $2
            AND u.disabled_at IS NULL
          RETURNING u.id, u.name, u.username, u.email, u.given_name AS "givenName", u.avatar_id AS "avatarId"`,
        [hashToken(token), userId],
      )
      return row ? signedInUser(row) : undefined
    },

    async stopActing(token, existingClient) {
      const q = existingClient ?? db
      await q.query('UPDATE sessions SET acting_as = NULL WHERE token_hash = $1', [hashToken(token)])
    },

    async clearActingAsIf(token, actingAsUserId) {
      await db.query(
        'UPDATE sessions SET acting_as = NULL WHERE token_hash = $1 AND acting_as = $2',
        [hashToken(token), actingAsUserId],
      )
    },

    async endSession(token, existingClient) {
      const q = existingClient ?? db
      await q.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)])
    },

    async revokeUserSessions(userId, options = {}) {
      const q = options.client ?? db
      if (options.exceptToken) {
        const { rowCount } = await q.query(
          'DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
          [userId, hashToken(options.exceptToken)],
        )
        return rowCount ?? 0
      }
      // Clear acting_as on any admin session impersonating this user without logging the admin out.
      await q.query('UPDATE sessions SET acting_as = NULL WHERE acting_as = $1', [userId])
      const { rowCount } = await q.query('DELETE FROM sessions WHERE user_id = $1', [userId])
      return rowCount ?? 0
    },

    async pruneSessions() {
      const { rowCount } = await db.query(
        'DELETE FROM sessions WHERE expires_at <= now() OR absolute_expires_at <= now()',
      )
      return rowCount ?? 0
    },
  }
}
