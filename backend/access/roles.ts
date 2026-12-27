import type { BindingSubject } from '#shared/access.ts'
import { sortPermissions, SYSTEM_ROLES, type BindingScope, type SystemRole } from '#shared/capabilities.ts'
import { transaction, type Client, type Database } from '../db.ts'

export async function writeSystemRoles(db: Database): Promise<void> {
  await transaction(db, async client => {
    await client.query('DELETE FROM roles WHERE system AND NOT (name = ANY($1::text[]))', [Object.keys(SYSTEM_ROLES)])
    for (const [name, role] of Object.entries(SYSTEM_ROLES)) {
      await client.query(
        `INSERT INTO roles (name, description, system, permissions)
         VALUES ($1, $2, true, $3::jsonb)
         ON CONFLICT (name) DO UPDATE
           SET description = excluded.description,
               system = true,
               permissions = excluded.permissions`,
        [name, role.description, JSON.stringify(sortPermissions(role.permissions))],
      )
    }
  })
}

export async function systemRoleId(client: Client, name: SystemRole): Promise<string> {
  const { rows: [role] } = await client.query<{ id: string }>('SELECT id FROM roles WHERE name = $1 AND system', [name])
  return role.id
}

export const BINDING_COLUMNS = 'subject, user_id, group_id, role_id, node_id, reach, space_id, document_id, document_reach, excluded_ids'

export function bindingValues(subject: BindingSubject, roleId: string, place: BindingScope) {
  return [
    subject.type,
    subject.type === 'user' ? subject.id : null,
    subject.type === 'group' ? subject.id : null,
    roleId,
    place.kind === 'organization' ? place.nodeId : null,
    place.kind === 'organization' ? place.reach : null,
    place.kind === 'space' ? place.spaceId : null,
    place.kind === 'document' ? place.documentId : null,
    place.kind === 'document' ? place.reach ?? 'self' : 'self',
    place.kind === 'document' ? [...(place.excludedIds ?? [])].sort() : [],
  ]
}

export async function bindSystemRole(
  client: Client,
  subject: BindingSubject,
  name: SystemRole,
  place: BindingScope,
): Promise<void> {
  const resolvedPlace: BindingScope =
    place.kind === 'organization' && place.nodeId === 'root'
      ? { ...place, nodeId: (await client.query<{ id: string }>('SELECT org_root() AS id')).rows[0].id }
      : place
  await client.query(
    `INSERT INTO bindings (${BINDING_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
    bindingValues(subject, await systemRoleId(client, name), resolvedPlace),
  )
}

const COMPANY: BindingScope = { kind: 'organization', nodeId: 'root', reach: 'descendants' }

export const ADMINISTRATOR: readonly { role: SystemRole; place: BindingScope }[] = [
  { role: 'GlobalAdmin', place: { kind: 'global' } },
  { role: 'OrgAdmin', place: COMPANY },
  { role: 'SpaceAdmin', place: COMPANY },
  { role: 'DocManager', place: COMPANY },
]
