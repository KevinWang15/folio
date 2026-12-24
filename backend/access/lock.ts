import type pg from 'pg'
import { transaction, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { loadReader } from './load.ts'
import { can, GLOBAL } from './policy.ts'

export const ACCESS_LOCK = 901_234_567

export interface AccessLockOptions {
  /**
   * When an action is performed while impersonating another user, pass the real
   * impersonator's user ID so we re-verify inside the lock that they are still
   * active and still hold `user.impersonate`.
   */
  impersonatorUserId?: string | null
}

/**
 * Serializes identity, RBAC, impersonation, PAT, and share-policy mutations
 * under one advisory transaction lock so concurrent revocations or admin resets
 * cannot race with authorization checks.
 */
export async function withAccessLock<T>(
  db: Database,
  work: (client: pg.PoolClient) => Promise<T>,
  options: AccessLockOptions = {},
): Promise<T> {
  return transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [ACCESS_LOCK])
    if (options.impersonatorUserId) {
      const { rows: [imp] } = await client.query<{ disabledAt: Date | null }>(
        'SELECT disabled_at AS "disabledAt" FROM users WHERE id = $1',
        [options.impersonatorUserId],
      )
      if (!imp || imp.disabledAt !== null) {
        throw new ApiProblem('forbidden', { detail: 'Impersonation session is no longer valid.' })
      }
      const impReader = await loadReader(client, options.impersonatorUserId)
      if (!can(impReader.tree, impReader.principal, 'user.impersonate', GLOBAL)) {
        throw new ApiProblem('forbidden', { detail: 'Impersonation permission has been revoked.' })
      }
    }
    return work(client)
  })
}
