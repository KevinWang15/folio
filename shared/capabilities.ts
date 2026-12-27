/**
 * Principled 4-scope RBAC vocabulary for Folio:
 * - `global`: system administration, users, roles, groups, impersonation, self-service workspace features.
 * - `organization`: company org hierarchy nodes (bound with explicit `reach`: `self` | `descendants` | `ancestors`).
 * - `space`: Wiki knowledge bases & private Personal Spaces (can be bound at an org or directly on a space).
 * - `document`: individual documents/folders (can be bound at an org, on a space, or directly on a document).
 *
 * Code always checks capabilities via the single evaluator (`backend/access/policy.ts`), never role names.
 */

const CAPABILITIES = {
  // Global administration
  'user.read': 'global',
  'user.write': 'global',
  'user.impersonate': 'global',
  'role.read': 'global',
  'role.write': 'global',
  'group.read': 'global',
  'group.write': 'global',
  'global-binding.read': 'global',
  'global-binding.write': 'global',
  'people.read': 'global',
  'search.reindex': 'global',
  'audit.read': 'global',

  // Global self-service & workspace features
  'favorite.read': 'global',
  'favorite.write': 'global',
  'notification.read': 'global',
  'notification.write': 'global',
  'token.read': 'global',
  'token.write': 'global',
  'setting.read': 'global',
  'setting.write': 'global',
  'ai.use': 'global',
  'template.read': 'global',
  'template.write': 'global',
  'personal-space.manage': 'global',

  // Organization tree & space creation
  'org.read': 'organization',
  'org.write': 'organization',
  'org-binding.read': 'organization',
  'org-binding.write': 'organization',
  'space.create': 'organization',

  // Wiki & Personal Spaces
  'space.read': 'space',
  'space.write': 'space',
  'space.delete': 'space',
  'space-binding.read': 'space',
  'space-binding.write': 'space',
  'doc.create': 'space',

  // Documents (Feishu-style granular permissions: view / comment / suggest / edit / manage)
  'doc.read': 'document',
  'doc.review': 'document',
  'doc.comment': 'document',
  'doc.suggest': 'document',
  'doc.write': 'document',
  'doc.delete': 'document',
  'doc.share': 'document',
  'doc.version.restore': 'document',
  'doc-binding.read': 'document',
  'doc-binding.write': 'document',
} as const satisfies Record<string, CapabilityScope>

export type CapabilityScope = 'global' | 'organization' | 'space' | 'document'

export type Capability = keyof typeof CAPABILITIES
type OfScope<S extends CapabilityScope> = { [K in Capability]: typeof CAPABILITIES[K] extends S ? K : never }[Capability]
export type GlobalCapability = OfScope<'global'>
export type OrganizationCapability = OfScope<'organization'>
export type SpaceCapability = OfScope<'space'>
export type DocumentCapability = OfScope<'document'>

export const ALL_CAPABILITIES = Object.keys(CAPABILITIES) as Capability[]

export const isCapability = (value: string): value is Capability => Object.hasOwn(CAPABILITIES, value)
export const scopeOf = (capability: Capability): CapabilityScope => CAPABILITIES[capability]
export const isGlobalCapability = (capability: Capability): capability is GlobalCapability => scopeOf(capability) === 'global'
export const isOrganizationCapability = (capability: Capability): capability is OrganizationCapability => scopeOf(capability) === 'organization'

export const ofScope = (scope: CapabilityScope): Capability[] =>
  ALL_CAPABILITIES.filter(capability => scopeOf(capability) === scope)

/** Code-defined conditions restricting a permission inside a role. */
const CONDITIONS = {
  ownerIsPrincipal: {
    capabilities: [
      'space.read',
      'space.write',
      'space.delete',
      'space-binding.read',
      'space-binding.write',
      'doc.create',
      'doc.read',
      'doc.review',
      'doc.comment',
      'doc.suggest',
      'doc.write',
      'doc.delete',
      'doc.share',
      'doc.version.restore',
      'doc-binding.read',
      'doc-binding.write',
    ] as const satisfies readonly Capability[],
  },
  managerIsPrincipal: {
    capabilities: ['group.read', 'group.write'] as const satisfies readonly Capability[],
  },
} as const

export type ConditionType = keyof typeof CONDITIONS

export interface PermissionCondition {
  type: ConditionType
}

export interface Permission {
  capability: Capability
  conditions: PermissionCondition[]
}

const isConditionType = (value: string): value is ConditionType => Object.hasOwn(CONDITIONS, value)

function conditionAllowedOn(type: ConditionType, capability: Capability): boolean {
  return (CONDITIONS[type].capabilities as readonly Capability[]).includes(capability)
}

export function conditionsForCapability(capability: Capability): ConditionType[] {
  return (Object.keys(CONDITIONS) as ConditionType[]).filter(type => conditionAllowedOn(type, capability))
}

export function permission(capability: Capability, ...conditions: ConditionType[]): Permission {
  return {
    capability,
    conditions: [...new Set(conditions)].sort().map(type => ({ type })),
  }
}

export const roleScope = (permissions: readonly Permission[]): CapabilityScope | undefined =>
  permissions.length > 0 ? scopeOf(permissions[0].capability) : undefined

export const SYSTEM_ROLES = {
  GlobalAdmin: {
    description: 'Full global administration: users, impersonation, roles, groups, global bindings, search reindex, templates, and workspace features',
    permissions: ofScope('global').map(cap => permission(cap)),
  },
  Personal: {
    description: 'Self-service features for a private account. Content permissions are granted on its own space.',
    permissions: [
      permission('personal-space.manage'),
      permission('favorite.read'),
      permission('favorite.write'),
      permission('notification.read'),
      permission('notification.write'),
      permission('setting.read'),
      permission('setting.write'),
      permission('token.read'),
      permission('token.write'),
      permission('ai.use'),
    ],
  },
  Member: {
    description: 'Standard signed-in member: personal space, AI assistant, favorites, notifications, settings, PATs, templates, directory lookup, and managed groups',
    permissions: [
      permission('people.read'),
      permission('role.read'),
      permission('favorite.read'),
      permission('favorite.write'),
      permission('notification.read'),
      permission('notification.write'),
      permission('token.read'),
      permission('token.write'),
      permission('setting.read'),
      permission('setting.write'),
      permission('ai.use'),
      permission('template.read'),
      permission('template.write'),
      permission('personal-space.manage'),
      permission('group.read', 'managerIsPrincipal'),
      permission('group.write', 'managerIsPrincipal'),
    ],
  },
  PublicViewer: {
    description: 'Read public templates and shared content',
    permissions: [
      permission('template.read'),
    ],
  },
  OrgAdmin: {
    description: 'Administer an organization node, its tree, space creation, and organization bindings',
    permissions: ofScope('organization').map(cap => permission(cap)),
  },
  OrgSpaceCreator: {
    description: 'Create new Wiki spaces under an organization node',
    permissions: [permission('org.read'), permission('space.create')],
  },
  SpaceViewer: {
    description: 'View a Wiki space and browse its page hierarchy',
    permissions: [permission('space.read')],
  },
  SpaceEditor: {
    description: 'View a Wiki space and create pages inside it',
    permissions: [permission('space.read'), permission('doc.create')],
  },
  SpaceAdmin: {
    description: 'Manage a Wiki space, its settings, pages, and space-level permissions',
    permissions: ofScope('space').map(cap => permission(cap)),
  },
  DocPublicReader: {
    description: 'Read published pages and their attachments',
    permissions: [permission('doc.read')],
  },
  DocViewer: {
    description: 'Read documents, discussion and history',
    permissions: [permission('doc.read'), permission('doc.review')],
  },
  DocCommenter: {
    description: 'Read, highlight/comment, and propose tracked suggestions on documents',
    permissions: [permission('doc.read'), permission('doc.review'), permission('doc.comment'), permission('doc.suggest')],
  },
  DocEditor: {
    description: 'Read, comment, suggest, edit, and restore versions of documents',
    permissions: [
      permission('doc.read'),
      permission('doc.review'),
      permission('doc.comment'),
      permission('doc.suggest'),
      permission('doc.write'),
      permission('doc.version.restore'),
    ],
  },
  DocManager: {
    description: 'Full document control: edit, delete, share links, version restore, and manage document permissions',
    permissions: ofScope('document').map(cap => permission(cap)),
  },
} satisfies Record<string, { description: string; permissions: Permission[] }>

export type SystemRole = keyof typeof SYSTEM_ROLES

export const ORG_REACHES = ['self', 'descendants', 'ancestors'] as const
export type OrgReach = (typeof ORG_REACHES)[number]

export const DOCUMENT_REACHES = ['self', 'children', 'descendants', 'subtree'] as const
export type DocumentReach = (typeof DOCUMENT_REACHES)[number]
export interface DocumentScope {
  reach?: DocumentReach
  excludedIds?: string[]
}

export type BindingScope =
  | { kind: 'global' }
  | { kind: 'organization'; nodeId: string; reach: OrgReach }
  | { kind: 'space'; spaceId: string }
  | ({ kind: 'document'; documentId: string } & DocumentScope)

/** Where a role's capabilities may be bound, by its scope kind. */
export const BINDABLE_AT = {
  global: ['global'],
  organization: ['organization'],
  space: ['organization', 'space'],
  document: ['organization', 'space', 'document'],
} as const satisfies Record<CapabilityScope, readonly BindingScope['kind'][]>

function permissionKey(p: Permission): string {
  return `${p.capability}|${p.conditions.map(c => c.type).join(',')}`
}

export function sortPermissions(permissions: readonly Permission[]): Permission[] {
  return [...permissions].sort((a, b) => {
    const byCap = a.capability.localeCompare(b.capability)
    if (byCap !== 0) return byCap
    if (a.conditions.length !== b.conditions.length) return a.conditions.length - b.conditions.length
    return permissionKey(a).localeCompare(permissionKey(b))
  })
}

export function parsePermissions(input: readonly unknown[]):
  | { ok: true; permissions: Permission[]; scope: CapabilityScope }
  | { ok: false; error: string } {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: 'A role needs at least one permission' }
  }
  const permissions: Permission[] = []
  const seen = new Set<string>()
  let scope: CapabilityScope | undefined

  for (const raw of input) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: 'Each permission must be an object with capability and conditions' }
    }
    const obj = raw as Record<string, unknown>
    for (const key of Object.keys(obj)) {
      if (key !== 'capability' && key !== 'conditions') {
        return { ok: false, error: `Unknown permission property: ${key}` }
      }
    }
    if (typeof obj.capability !== 'string' || !isCapability(obj.capability)) {
      return { ok: false, error: `Unknown capability: ${String(obj.capability)}` }
    }
    const capability = obj.capability
    const capScope = scopeOf(capability)
    if (scope !== undefined && scope !== capScope) {
      return { ok: false, error: 'A role cannot mix capabilities of different scope kinds' }
    }
    scope = capScope

    const rawConditions = obj.conditions === undefined ? [] : obj.conditions
    if (!Array.isArray(rawConditions)) {
      return { ok: false, error: `Conditions for ${capability} must be an array` }
    }
    const condTypes: ConditionType[] = []
    for (const rawCond of rawConditions) {
      if (typeof rawCond !== 'object' || rawCond === null || Array.isArray(rawCond)) {
        return { ok: false, error: `Invalid condition on ${capability}` }
      }
      const condObj = rawCond as Record<string, unknown>
      const keys = Object.keys(condObj)
      if (keys.length !== 1 || keys[0] !== 'type' || typeof condObj.type !== 'string' || !isConditionType(condObj.type)) {
        return { ok: false, error: `Unknown condition: ${String(condObj.type)}` }
      }
      if (!conditionAllowedOn(condObj.type, capability)) {
        return { ok: false, error: `Condition ${condObj.type} is not supported on ${capability}` }
      }
      if (condTypes.includes(condObj.type)) {
        return { ok: false, error: `Duplicate condition ${condObj.type} on ${capability}` }
      }
      condTypes.push(condObj.type)
    }

    const parsed = permission(capability, ...condTypes)
    if (seen.has(capability)) {
      return { ok: false, error: `Duplicate permission: ${capability}` }
    }
    seen.add(capability)
    permissions.push(parsed)
  }

  return { ok: true, permissions: sortPermissions(permissions), scope: scope! }
}
