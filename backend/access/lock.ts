import type pg from 'pg'
import type { AuditActor } from '../audit.ts'
import { transaction, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { mayImpersonate } from './access.ts'

const ACCESS_LOCK = 901_234_567

/**
 * Serializes identity, RBAC, impersonation, PAT, share-policy and document-tree mutations
 * under one advisory transaction lock so concurrent revocations or admin resets
 * cannot race with authorization checks. When `actor` acts through an impersonation
 * session, the lock re-checks that the impersonator is still active and still holds
 * `user.impersonate`. `actor` is null only when nobody is signed in (sign-up).
 */
export async function withAccessLock<T>(
  db: Database,
  actor: AuditActor | null,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [ACCESS_LOCK])
    const impersonatorId = actor?.impersonatorUserId
    if (impersonatorId) {
      const { rows: [imp] } = await client.query<{ disabledAt: Date | null }>(
        'SELECT disabled_at AS "disabledAt" FROM users WHERE id = $1',
        [impersonatorId],
      )
      if (!imp || imp.disabledAt !== null) {
        throw new ApiProblem('forbidden', { detail: 'Impersonation session is no longer valid.' })
      }
      if (!await mayImpersonate(client, impersonatorId)) {
        throw new ApiProblem('forbidden', { detail: 'Impersonation permission has been revoked.' })
      }
    }
    return work(client)
  })
}
