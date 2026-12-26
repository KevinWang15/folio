import type { Client } from '../db.ts'
import { bindSystemRole } from '../access/roles.ts'

// A self-service account must never inherit the staff directory or Company bindings.
export async function provisionAccount(
  client: Client,
  userId: string,
  username: string,
  profile: 'staff' | 'personal' = 'staff',
): Promise<void> {
  const subject = { type: 'user', id: userId } as const
  if (profile === 'personal') {
    await bindSystemRole(client, subject, 'Personal', { kind: 'global' })
  } else {
    await bindSystemRole(client, subject, 'Member', { kind: 'global' })
    await bindSystemRole(client, subject, 'OrgSpaceCreator', { kind: 'organization', nodeId: 'root', reach: 'self' })
    await bindSystemRole(client, subject, 'SpaceViewer', { kind: 'organization', nodeId: 'root', reach: 'self' })
    await bindSystemRole(client, subject, 'DocViewer', { kind: 'organization', nodeId: 'root', reach: 'self' })
  }

  const slug = `personal-${userId}`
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
