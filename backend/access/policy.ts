import {
  BINDABLE_AT,
  isGlobalCapability,
  isOrganizationCapability,
  roleScope,
  scopeOf,
  type BindingScope,
  type Capability,
  type CapabilityScope,
  type DocumentCapability,
  type OrganizationCapability,
  type OrgReach,
  type Permission,
  type PermissionCondition,
  type SpaceCapability,
} from '#shared/capabilities.ts'
import type { Abilities } from '#shared/session.ts'
import type { OrgTree } from './tree.ts'

/**
 * Single pure RBAC evaluator across all 4 scopes (`global`, `organization`, `space`, `document`).
 * Permissions only add; nothing denies another grant. No role name is special.
 */

export type Place =
  | { kind: 'global' }
  | { kind: 'organization'; nodeId: string; reach: OrgReach }
  | { kind: 'space'; spaceId: string; orgNodeId: string | null }
  | { kind: 'document'; documentId: string; spaceId: string; orgNodeId: string | null }

export type Target =
  | { kind: 'global' }
  | { kind: 'organization'; nodeId: string }
  | { kind: 'space'; spaceId: string; orgNodeId: string | null }
  | { kind: 'document'; documentId: string; spaceId: string; orgNodeId: string | null }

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
  via: { type: 'user' } | { type: 'group'; id: string; name: string } | { type: 'anyone' }
  roleName: string
  permissions: readonly Permission[]
  place: Place
}

export interface Principal {
  userId: string | null
  bindings: readonly EffectiveBinding[]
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
      if (place.kind === 'document') return place.documentId === target.documentId
      if (place.kind === 'space') return place.spaceId === target.spaceId
      return place.kind === 'organization' && target.orgNodeId !== null && coversNode(tree, place, target.orgNodeId)
  }
}

export function conditionHolds(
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
  const globalSet = new Set<string>(global)
  const ownGlobal = principal.userId === null
    ? []
    : unique(
        principal.bindings.flatMap(binding =>
          binding.place.kind === 'global'
            ? binding.permissions
              .filter(p => p.conditions.length > 0 && isGlobalCapability(p.capability) && !globalSet.has(p.capability))
              .map(p => p.capability as Abilities['ownGlobal'][number])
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
  return { global, ownGlobal, organization }
}

function reachedNodes(tree: OrgTree, place: Extract<Place, { kind: 'organization' }>): string[] {
  switch (place.reach) {
    case 'self': return [place.nodeId]
    case 'descendants': return tree.subtree(place.nodeId)
    case 'ancestors': return tree.path(place.nodeId).map(node => node.id)
  }
}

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

export function grantedDocuments(
  principal: Principal,
  capability: DocumentCapability,
): Set<string> {
  return new Set(
    principal.bindings.flatMap(binding =>
      binding.place.kind === 'document' && binding.permissions.some(p => p.capability === capability && p.conditions.length === 0)
        ? [binding.place.documentId]
        : [],
    ),
  )
}

export function bindingScope(place: Place): BindingScope {
  switch (place.kind) {
    case 'global': return { kind: 'global' }
    case 'organization': return { kind: 'organization', nodeId: place.nodeId, reach: place.reach }
    case 'space': return { kind: 'space', spaceId: place.spaceId }
    case 'document': return { kind: 'document', documentId: place.documentId }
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

export function bindingAuthorityProblem(tree: OrgTree, actor: Principal, place: Place): string | undefined {
  const target: Target =
    place.kind === 'global'
      ? GLOBAL
      : place.kind === 'organization'
        ? atOrg(place.nodeId)
        : place.kind === 'space'
          ? { kind: 'space', spaceId: place.spaceId, orgNodeId: place.orgNodeId }
          : { kind: 'document', documentId: place.documentId, spaceId: place.spaceId, orgNodeId: place.orgNodeId }

  const [capability] = bindingCapability(target, 'write')
  const granting = grantingBindings(tree, actor, capability, target)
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
