import type { Client, Database } from '../db.ts'
import { loadReader, type Reader } from './load.ts'
import { can, GLOBAL } from './policy.ts'

export interface Access {
  reader(userId: string | null): Promise<Reader>
  mayImpersonate(userId: string): Promise<boolean>
  canReadManagedGroups(reader: Reader): Promise<boolean>
}

/** Whether `userId` holds `user.impersonate` globally. */
export async function mayImpersonate(client: Client, userId: string): Promise<boolean> {
  const { tree, principal } = await loadReader(client, userId)
  return can(tree, principal, 'user.impersonate', GLOBAL)
}

export function createAccess(db: Database): Access {
  return {
    reader(userId) {
      return loadReader(db, userId)
    },
    mayImpersonate: userId => mayImpersonate(db, userId),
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
