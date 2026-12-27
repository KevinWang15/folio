import type { Database } from '../db.ts'
import { loadReader, type Reader } from './load.ts'
import { can, GLOBAL } from './policy.ts'

export interface Access {
  reader(userId: string | null): Promise<Reader>
  mayImpersonate(userId: string): Promise<boolean>
  canReadManagedGroups(reader: Reader): Promise<boolean>
}

export function createAccess(db: Database): Access {
  return {
    reader(userId) {
      return loadReader(db, userId)
    },
    async mayImpersonate(userId) {
      const r = await loadReader(db, userId)
      return can(r.tree, r.principal, 'user.impersonate', GLOBAL)
    },
    async canReadManagedGroups(reader) {
      const userId = reader.principal.userId
      if (!userId || !can(reader.tree, reader.principal, 'group.read', GLOBAL, { managerIds: [userId] })) return false
      const { rows: [row] } = await db.query<{ yes: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM group_managers WHERE user_id = $1) AS yes',
        [userId],
      )
      return Boolean(row?.yes)
    },
  }
}
