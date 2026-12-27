import type { BindingScope, Capability, CapabilityScope, Permission, PermissionCondition } from './capabilities.ts'

export interface OrgNodeView {
  id: string
  parentId: string | null
  name: string
  path: string[]
  readable: boolean
  writable?: boolean
  memberCount: number
  spaceCount: number
}

export interface OrgTreeView {
  rootId: string
  nodes: OrgNodeView[]
}

export interface RoleView {
  id: string
  name: string
  description: string
  system: boolean
  scope: CapabilityScope
  permissions: Permission[]
  bindingCount: number
}

export interface GroupMemberView {
  id: string
  name: string
  username: string
  avatar?: string
  isManager: boolean
}

export interface GroupView {
  id: string
  name: string
  description: string
  avatar?: string
  memberCount: number
  canManage: boolean
  managerIds: string[]
  members?: GroupMemberView[]
}

export type BindingSubject =
  | { type: 'user'; id: string }
  | { type: 'group'; id: string }
  | { type: 'anyone' }

export interface NewBinding {
  subject: BindingSubject
  roleId: string
  scope: BindingScope
}

export interface BindingView {
  id: string
  subject:
    | { type: 'user'; id: string; name: string; username: string }
    | { type: 'group'; id: string; name: string }
    | { type: 'anyone' }
  role: { id: string; name: string; scope: CapabilityScope }
  scope: BindingScope
  scopeLabel: string
  publication: boolean
  inherited?: boolean
  removable?: boolean
  createdAt: string
}

export interface ManagedUserView {
  id: string
  name: string
  username: string
  email: string | null
  givenName: string | null
  avatar?: string
  orgNodeId: string
  orgPath: string[]
  hasPassword: boolean
  hasOidc: boolean
  isFullAdmin: boolean
  disabledAt: string | null
  ownedDocCount?: number
  activeSessions?: number
  createdAt: string
  lastSignedInAt: string | null
  lastActiveAt: string | null
}

export interface PersonLookupItem {
  kind: 'user' | 'group'
  id: string
  name: string
  handle: string
  subtitle?: string
  avatar?: string
}

export interface ExplainGrant {
  bindingId: string
  roleName: string
  via: { type: 'user' } | { type: 'group'; id: string; name: string } | { type: 'anyone' } | { type: 'share'; id: string }
  scope: BindingScope
  conditions: PermissionCondition[]
}

export interface ExplainResponse {
  allowed: boolean
  conditional?: boolean
  capability: Capability
  grants: ExplainGrant[]
}

export const ORG_PATH = '/api/org'
export const ROLES_PATH = '/api/access/roles'
export const GROUPS_PATH = '/api/access/groups'
export const groupAvatarPath = (id: string) => `${GROUPS_PATH}/${encodeURIComponent(id)}/avatar`
export const BINDINGS_PATH = '/api/access/bindings'
export const USERS_PATH = '/api/access/users'
export const PEOPLE_PATH = '/api/access/people'
export const EXPLAIN_PATH = '/api/access/explain'
