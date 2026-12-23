export interface AuditActorView {
  id: string
  name: string
  username: string
}

export interface AuditEntryView {
  id: string
  actorType: 'user' | 'system' | 'anonymous'
  actor: AuditActorView | null
  impersonator: AuditActorView | null
  action: string
  targetType: string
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
