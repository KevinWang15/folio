import type { Client } from '../db.ts'
import { bindSystemRole } from '../access/roles.ts'

/**
 * Provisions a newly created Folio account with explicit RBAC bindings and a private "My Space":
 * 1. `Member` globally (self-service workspace, AI, templates, favorites, tokens, personal-space).
 * 2. `SpaceViewer` + `DocViewer` at `Company` (`reach: 'self'`) so company-wide handbook spaces
 *    are visible while child-org private spaces remain hidden until explicitly granted.
 * 3. `OrgSpaceCreator` at `Company` (`reach: 'self'`) so colleagues can create shared spaces.
 * 4. Personal Space (`kind = 'personal'`, `owner_id = userId`) with `SpaceAdmin` + `DocManager`
 *    bound directly to the user so their personal drive works immediately and privately.
 */
export async function provisionAccount(client: Client, userId: string, username: string): Promise<void> {
  const subject = { type: 'user', id: userId } as const
  await bindSystemRole(client, subject, 'Member', { kind: 'global' })
  await bindSystemRole(client, subject, 'OrgSpaceCreator', { kind: 'organization', nodeId: 'root', reach: 'self' })
  await bindSystemRole(client, subject, 'SpaceViewer', { kind: 'organization', nodeId: 'root', reach: 'self' })
  await bindSystemRole(client, subject, 'DocViewer', { kind: 'organization', nodeId: 'root', reach: 'self' })

  const slug = `personal-${userId.slice(0, 8)}`
  const { rows: [space] } = await client.query<{ id: string }>(
    `INSERT INTO spaces (slug, name, description, icon, kind, owner_id, created_by)
     VALUES ($1, 'My Space', $2, 'folder', 'personal', $3, $3)
     ON CONFLICT (owner_id) WHERE kind = 'personal' DO UPDATE SET updated_at = now()
     RETURNING id`,
    [slug, `Private workspace for ${username}`, userId],
  )
  await bindSystemRole(client, subject, 'SpaceAdmin', { kind: 'space', spaceId: space.id })
  await bindSystemRole(client, subject, 'DocManager', { kind: 'space', spaceId: space.id })
}
