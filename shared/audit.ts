type AuditEvents = {
  auth: 'signup' | 'login' | 'login_fail' | 'logout' | 'password_change' | 'impersonate_start' | 'impersonate_stop'
  token: 'create' | 'update' | 'regenerate' | 'revoke'
  user: 'create' | 'update' | 'delete' | 'disable' | 'enable' | 'ownership_transfer' | 'password_reset' | 'password_remove' | 'sessions_revoke' | 'admin_grant' | 'admin_revoke'
  org: 'create' | 'update' | 'delete'
  rbac: 'role_create' | 'role_update' | 'role_delete' | 'group_create' | 'group_update' | 'group_delete' | 'member_add' | 'member_remove' | 'manager_add' | 'manager_remove' | 'bind' | 'unbind'
  space: 'create' | 'update' | 'delete'
  document: 'create' | 'update' | 'move' | 'trash' | 'restore' | 'purge' | 'version_restore' | 'share_create' | 'share_revoke' | 'invite' | 'cancel_invite' | 'accept_invite'
  settings: 'update'
  ai: 'key_save' | 'key_delete'
}

export type AuditCategory = keyof AuditEvents
/** What an audit entry is about, as the backend records it. */
export type AuditTargetType =
  | 'User' | 'Document' | 'Space' | 'Binding' | 'Role' | 'Group' | 'OrgNode' | 'ShareLink' | 'Invitation'
  | 'PersonalAccessToken' | 'UserAiKey' | 'Settings'
export type AuditAction = { [K in AuditCategory]: `${K}.${AuditEvents[K]}` }[AuditCategory]

interface AuditActorView {
  id: string
  name: string
  username: string
}

export interface AuditEntryView {
  id: string
  actorType: 'user' | 'system' | 'anonymous'
  actor: AuditActorView | null
  impersonator: AuditActorView | null
  action: AuditAction
  targetType: AuditTargetType
  targetId: string | null
  before: unknown
  after: unknown
  ip: string | null
  userAgent: string | null
  createdAt: string
}

export interface AuditLogResponse {
  entries: AuditEntryView[]
  nextCursor: string | null
}

export const AUDIT_PATH = '/api/audit'
