import {
  BINDABLE_AT,
  isGlobalCapability,
  isOrganizationCapability,
  roleScope,
  scopeOf,
  SYSTEM_ROLES,
  type BindingScope,
  type Capability,
  type CapabilityScope,
  type DocumentCapability,
  type OrganizationCapability,
  type DocumentScope,
  type OrgReach,
  type Permission,
  type PermissionCondition,
  type SpaceCapability,
} from '#shared/capabilities.ts'
import type { SharingRole } from '#shared/documents.ts'
import type { Abilities } from '#shared/session.ts'
import type { OrgTree } from './tree.ts'

/**
 * Single pure RBAC evaluator across all 4 scopes (`global`, `organization`, `space`, `document`).
 * Every route, WebSocket room, attachment download, search filter, and AI tool authorizes through
 * this evaluator. Permissions only add; nothing denies another grant, and no role name is special.
 */

export type Place =
  | { kind: 'global' }
  | { kind: 'organization'; nodeId: string; reach: OrgReach }
  | { kind: 'space'; spaceId: string; orgNodeId: string | null }
  | ({ kind: 'document'; documentId: string; spaceId: string; orgNodeId: string | null; anchorOwnerId?: string | null; coveredIds?: ReadonlySet<string> } & DocumentScope)

export type Target =
  | { kind: 'global' }
  | { kind: 'organization'; nodeId: string }
  | { kind: 'space'; spaceId: string; orgNodeId: string | null }
  | { kind: 'document'; documentId: string; spaceId: string; orgNodeId: string | null }
  | { kind: 'document'; documentId: null; parentId: string | null; spaceId: string; orgNodeId: string | null }

export interface ResourceContext {
  ownerId?: string | null
  managerIds?: readonly string[]
}

export const GLOBAL: Target = { kind: 'global' }
export const atOrg = (nodeId: string): Target => ({ kind: 'organization', nodeId })
export const onSpace = (space: { id: string; orgNodeId: string | null }): Target => ({
  kind: 'space',
  spaceId: space.id,
  orgNodeId: space.orgNodeId,
})
export const onDocument = (doc: { id: string; spaceId: string; orgNodeId: string | null }): Target => ({
  kind: 'document',
  documentId: doc.id,
  spaceId: doc.spaceId,
  orgNodeId: doc.orgNodeId,
})

export interface EffectiveBinding {
  id: string
  via: { type: 'user' } | { type: 'group'; id: string; name: string } | { type: 'anyone' } | { type: 'share'; id: string }
  roleName: string
  permissions: readonly Permission[]
  place: Place
}

export interface Principal {
  userId: string | null
  bindings: readonly EffectiveBinding[]
}

const SHARING_ROLE = {
  viewer: 'DocViewer',
  reviewer: 'DocReviewer',
  commenter: 'DocCommenter',
  editor: 'DocEditor',
} as const satisfies Record<SharingRole, keyof typeof SYSTEM_ROLES>

export function sharingRole(role: SharingRole) {
  const name = SHARING_ROLE[role]
  return { name, permissions: SYSTEM_ROLES[name].permissions }
}

function coversNode(tree: OrgTree, place: Extract<Place, { kind: 'organization' }>, nodeId: string): boolean {
  switch (place.reach) {
    case 'self': return place.nodeId === nodeId
    case 'descendants': return tree.isAncestorOrSelf(place.nodeId, nodeId)
    case 'ancestors': return tree.isAncestorOrSelf(nodeId, place.nodeId)
  }
}

function covers(tree: OrgTree, place: Place, target: Target): boolean {
  switch (target.kind) {
    case 'global':
      return place.kind === 'global'
    case 'organization':
      return place.kind === 'organization' && coversNode(tree, place, target.nodeId)
    case 'space':
      if (place.kind === 'space') return place.spaceId === target.spaceId
      return place.kind === 'organization' && target.orgNodeId !== null && coversNode(tree, place, target.orgNodeId)
    case 'document':
      if (place.kind === 'document') {
        if (place.spaceId !== target.spaceId) return false
        if (target.documentId !== null) return place.coveredIds?.has(target.documentId) ?? place.documentId === target.documentId
        // A proposed page has no ID yet. Only a grant that extends to a
        // new child of this visible parent can cover it.
        if (!target.parentId || !place.reach || place.reach === 'self') return false
        if (target.parentId === place.documentId) return true
        return place.reach !== 'children' && !!place.coveredIds?.has(target.parentId)
      }
      if (place.kind === 'space') return place.spaceId === target.spaceId
      return place.kind === 'organization' && target.orgNodeId !== null && coversNode(tree, place, target.orgNodeId)
  }
}

function conditionHolds(
  principal: Principal,
  condition: PermissionCondition,
  resource?: ResourceContext,
): boolean {
  switch (condition.type) {
    case 'ownerIsPrincipal':
      return principal.userId !== null && Boolean(resource?.ownerId) && principal.userId === resource!.ownerId
    case 'managerIsPrincipal':
      return principal.userId !== null && Boolean(resource?.managerIds?.includes(principal.userId))
  }
}

function permissionMatches(
  principal: Principal,
  permission: Permission,
  capability: Capability,
  resource?: ResourceContext,
): boolean {
  return permission.capability === capability
    && permission.conditions.every(cond => conditionHolds(principal, cond, resource))
}

export function grantingBindings(
  tree: OrgTree,
  principal: Principal,
  capability: Capability,
  target: Target,
  resource?: ResourceContext,
): EffectiveBinding[] {
  if (scopeOf(capability) !== target.kind) return []
  return principal.bindings.filter(binding =>
    covers(tree, binding.place, target)
    && binding.permissions.some(p => permissionMatches(principal, p, capability, resource)),
  )
}

export function explainBindings(
  tree: OrgTree,
  principal: Principal,
  capability: Capability,
  target: Target,
): { binding: EffectiveBinding; conditions: PermissionCondition[] }[] {
  if (scopeOf(capability) !== target.kind) return []
  const matches: { binding: EffectiveBinding; conditions: PermissionCondition[] }[] = []
  for (const binding of principal.bindings) {
    if (!covers(tree, binding.place, target)) continue
    const matching = binding.permissions.filter(p => p.capability === capability)
    if (matching.length === 0) continue
    const unconditional = matching.find(p => p.conditions.length === 0)
    matches.push({ binding, conditions: unconditional ? [] : matching[0].conditions })
  }
  return matches
}

export function can(
  tree: OrgTree,
  principal: Principal,
  capability: Capability,
  target: Target = GLOBAL,
  resource?: ResourceContext,
): boolean {
  return grantingBindings(tree, principal, capability, target, resource).length > 0
}

// Predict creation controls for a space root or a readable parent. Mutations
// re-evaluate the actual inserted document before committing.
export function canCreateDocument(
  tree: OrgTree, principal: Principal,
  space: { id: string; orgNodeId: string | null; ownerId: string | null },
  parentId: string | null = null,
): boolean {
  return principal.userId !== null
    && can(tree, principal, 'doc.create', onSpace(space), { ownerId: space.ownerId })
    && can(tree, principal, 'doc.read', {
      kind: 'document', documentId: null, parentId, spaceId: space.id, orgNodeId: space.orgNodeId,
    }, { ownerId: principal.userId })
}

const unique = <T>(values: T[]) => [...new Set(values)].sort()

export function abilitiesOf(principal: Principal): Abilities {
  const global = unique(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'global'
        ? binding.permissions
          .filter(p => p.conditions.length === 0 && isGlobalCapability(p.capability))
          .map(p => p.capability as Abilities['global'][number])
        : [],
    ),
  )
  const organization = unique(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'organization'
        ? binding.permissions
          .filter(p => p.conditions.length === 0 && isOrganizationCapability(p.capability))
          .map(p => p.capability as Abilities['organization'][number])
        : [],
    ),
  )
  return { global, organization }
}

function reachedNodes(tree: OrgTree, place: Extract<Place, { kind: 'organization' }>): string[] {
  switch (place.reach) {
    case 'self': return [place.nodeId]
    case 'descendants': return tree.subtree(place.nodeId)
    case 'ancestors': return tree.path(place.nodeId).map(node => node.id)
  }
}

const hasOnlyOwnerCondition = (p: Permission) =>
  p.conditions.length === 1 && p.conditions[0]!.type === 'ownerIsPrincipal'

/** Org nodes where `principal` unconditionally holds `capability`. */
export function grantedOrgNodes(
  tree: OrgTree,
  principal: Principal,
  capability: OrganizationCapability | SpaceCapability | DocumentCapability,
): Set<string> {
  return new Set(
    principal.bindings.flatMap(({ permissions, place }) =>
      place.kind === 'organization' && permissions.some(p => p.capability === capability && p.conditions.length === 0)
        ? reachedNodes(tree, place)
        : [],
    ),
  )
}

/** Org nodes where `principal` holds `capability` ONLY under the `ownerIsPrincipal` condition. */
export function grantedOwnOrgNodes(
  tree: OrgTree,
  principal: Principal,
  capability: SpaceCapability | DocumentCapability,
): Set<string> {
  if (principal.userId === null) return new Set()
  const unconditional = grantedOrgNodes(tree, principal, capability)
  return new Set(
    principal.bindings.flatMap(({ permissions, place }) =>
      place.kind === 'organization' && permissions.some(p => p.capability === capability && hasOnlyOwnerCondition(p))
        ? reachedNodes(tree, place).filter(id => !unconditional.has(id))
        : [],
    ),
  )
}

/** Spaces where `principal` unconditionally holds `capability`. */
export function grantedSpaces(
  principal: Principal,
  capability: SpaceCapability | DocumentCapability,
): Set<string> {
  return new Set(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'space' && binding.permissions.some(p => p.capability === capability && p.conditions.length === 0)
        ? [binding.place.spaceId]
        : [],
    ),
  )
}

/** Spaces where `principal` holds `capability` ONLY under `ownerIsPrincipal`. */
export function grantedOwnSpaces(
  principal: Principal,
  capability: SpaceCapability | DocumentCapability,
): Set<string> {
  if (principal.userId === null) return new Set()
  const unconditional = grantedSpaces(principal, capability)
  return new Set(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'space'
      && !unconditional.has(binding.place.spaceId)
      && binding.permissions.some(p => p.capability === capability && hasOnlyOwnerCondition(p))
        ? [binding.place.spaceId]
        : [],
    ),
  )
}

/** Documents where `principal` unconditionally holds `capability`. */
export function grantedDocuments(
  principal: Principal,
  capability: DocumentCapability,
): Set<string> {
  return new Set(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'document' && binding.permissions.some(p => p.capability === capability && p.conditions.length === 0)
        ? [...(binding.place.coveredIds ?? [binding.place.documentId])]
        : [],
    ),
  )
}

/** Documents where `principal` holds `capability` ONLY under `ownerIsPrincipal`. */
export function grantedOwnDocuments(
  principal: Principal,
  capability: DocumentCapability,
): Set<string> {
  if (principal.userId === null) return new Set()
  const unconditional = grantedDocuments(principal, capability)
  return new Set(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'document'
      && binding.permissions.some(p => p.capability === capability && hasOnlyOwnerCondition(p))
        ? [...(binding.place.coveredIds ?? [binding.place.documentId])].filter(id => !unconditional.has(id))
        : [],
    ),
  )
}

/**
 * Capability-based check for full administrator authority (never inspects role names):
 * holds global admin capabilities plus org-binding.write across the entire company tree.
 */
export function isFullAdministrator(tree: OrgTree, principal: Principal): boolean {
  return can(tree, principal, 'user.write', GLOBAL)
    && can(tree, principal, 'role.write', GLOBAL)
    && can(tree, principal, 'global-binding.write', GLOBAL)
    && bindingAuthorityProblem(tree, principal, { kind: 'organization', nodeId: tree.root.id, reach: 'descendants' }) === undefined
}

const PRIVILEGED_GLOBAL_CAPS: readonly Capability[] = [
  'user.write',
  'role.write',
  'global-binding.write',
  'user.impersonate',
]

/**
 * True when an account holds full admin or delegated administrative capabilities
 * (user/role/binding write, impersonation, or org-binding write). Impersonating or managing
 * such an account takes full administrator authority, except editing your own profile and
 * revoking your own sessions.
 */
export function isPrivilegedAccount(tree: OrgTree, principal: Principal): boolean {
  if (isFullAdministrator(tree, principal)) return true
  if (PRIVILEGED_GLOBAL_CAPS.some(cap => can(tree, principal, cap, GLOBAL))) return true
  return grantedOrgNodes(tree, principal, 'org-binding.write').size > 0
}

/** The target a binding at `place` is checked against. */
export function targetOf(place: Place): Target {
  switch (place.kind) {
    case 'global': return GLOBAL
    case 'organization': return atOrg(place.nodeId)
    case 'space': return { kind: 'space', spaceId: place.spaceId, orgNodeId: place.orgNodeId }
    case 'document': return { kind: 'document', documentId: place.documentId, spaceId: place.spaceId, orgNodeId: place.orgNodeId }
  }
}

export function bindingScope(place: Place): BindingScope {
  switch (place.kind) {
    case 'global': return { kind: 'global' }
    case 'organization': return { kind: 'organization', nodeId: place.nodeId, reach: place.reach }
    case 'space': return { kind: 'space', spaceId: place.spaceId }
    case 'document': return { kind: 'document', documentId: place.documentId, reach: place.reach, excludedIds: place.excludedIds }
  }
}

const BINDS: Record<CapabilityScope, string> = {
  global: 'A global role binds globally',
  organization: 'An organization role binds at an organization node',
  space: 'A space role binds at an organization node or on a space',
  document: 'A document role binds at an organization node, on a space, or on a document',
}

export function bindingShapeProblem(permissions: readonly Permission[], place: Place): string | undefined {
  const scope = roleScope(permissions)
  if (!scope) return 'This role has no valid permissions'
  return (BINDABLE_AT[scope] as readonly string[]).includes(place.kind) ? undefined : BINDS[scope]
}

const ON: Record<Target['kind'], string> = {
  global: '',
  organization: ' at this organization',
  space: ' on this space',
  document: ' on this document',
}

export const missingCapability = (capability: Capability, where: Target['kind']) =>
  `You need ${capability}${ON[where]}`

const BINDING_CAP = {
  global: 'global-binding',
  organization: 'org-binding',
  space: 'space-binding',
  document: 'doc-binding',
} as const

export function bindingCapability(place: Target, access: 'read' | 'write'): [Capability, Target] {
  return [`${BINDING_CAP[place.kind]}.${access}` as Capability, place]
}

export function bindingAuthorityProblem(
  tree: OrgTree,
  actor: Principal,
  place: Place,
  resource?: ResourceContext,
): string | undefined {
  const target = targetOf(place)
  const [capability] = bindingCapability(target, 'write')
  const granting = grantingBindings(tree, actor, capability, target, resource)
  if (granting.length === 0) return missingCapability(capability, target.kind)
  if (place.kind !== 'organization') return undefined

  switch (place.reach) {
    case 'self':
      return undefined
    case 'descendants':
      return granting.some(b => b.place.kind === 'organization' && b.place.reach === 'descendants')
        ? undefined
        : `${missingCapability(capability, 'organization')} with descendants reach`
    case 'ancestors':
      return tree.path(place.nodeId).every(node => can(tree, actor, capability, atOrg(node.id)))
        ? undefined
        : `${missingCapability(capability, 'organization')} along its path to root`
  }
}
