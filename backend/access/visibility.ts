import type { SearchType } from '#shared/search.ts'
import { grants, type TokenPermissions } from '#shared/tokens.ts'
import type { Reader } from './load.ts'
import {
  grantedDocuments,
  grantedOrgNodes,
  grantedOwnDocuments,
  grantedOwnOrgNodes,
  grantedOwnSpaces,
  grantedSpaces,
} from './policy.ts'

/**
 * Evaluator-compiled visibility sets for SQL queries and Meilisearch filters.
 * Unconditional grants allow any record in the covered org/space/document; conditional
 * `ownerIsPrincipal` grants (`own*`) allow ONLY records whose `owner_id = userId` AND whose
 * place is covered by an actual conditional RBAC binding. Never grants unconditional owner access.
 */

export interface DocVisibility {
  userId: string | null
  orgNodes: string[]
  spaces: string[]
  documents: string[]
  ownOrgNodes: string[]
  ownSpaces: string[]
  ownDocuments: string[]
}

export interface SpaceVisibility {
  userId: string | null
  orgNodes: string[]
  spaces: string[]
  ownOrgNodes: string[]
  ownSpaces: string[]
}

export function spaceVisibilityOf({ tree, principal }: Reader): SpaceVisibility {
  return {
    userId: principal.userId,
    orgNodes: [...grantedOrgNodes(tree, principal, 'space.read')],
    spaces: [...grantedSpaces(principal, 'space.read')],
    ownOrgNodes: [...grantedOwnOrgNodes(tree, principal, 'space.read')],
    ownSpaces: [...grantedOwnSpaces(principal, 'space.read')],
  }
}

export function docVisibilityOf({ tree, principal }: Reader, capability: 'doc.read' | 'doc.review' | 'doc.delete' | 'doc-binding.read' | 'doc-binding.write' = 'doc.read'): DocVisibility {
  return {
    userId: principal.userId,
    orgNodes: [...grantedOrgNodes(tree, principal, capability)],
    spaces: [...grantedSpaces(principal, capability)],
    documents: [...grantedDocuments(principal, capability)],
    ownOrgNodes: [...grantedOwnOrgNodes(tree, principal, capability)],
    ownSpaces: [...grantedOwnSpaces(principal, capability)],
    ownDocuments: [...grantedOwnDocuments(principal, capability)],
  }
}

/** SQL visibility predicate for spaces (`sp`), taking 5 sequential positional parameters starting at `first`. */
export const spaceSeenWhere = (first: number, alias = 'sp') => `(
  ${alias}.org_node_id = ANY($${first}::uuid[])
  OR ${alias}.id = ANY($${first + 1}::uuid[])
  OR (
    $${first + 2}::uuid IS NOT NULL
    AND ${alias}.owner_id = $${first + 2}
    AND (${alias}.org_node_id = ANY($${first + 3}::uuid[]) OR ${alias}.id = ANY($${first + 4}::uuid[]))
  )
)`

export const spaceSeenParams = (v: SpaceVisibility) => [
  v.orgNodes,
  v.spaces,
  v.userId,
  v.ownOrgNodes,
  v.ownSpaces,
]

/** SQL visibility predicate for documents (`d` joined with `sp`), taking 7 sequential positional parameters starting at `first`. */
export const docSeenWhere = (first: number, docAlias = 'd', spaceAlias = 'sp') => `(
  ${spaceAlias}.org_node_id = ANY($${first}::uuid[])
  OR ${docAlias}.space_id = ANY($${first + 1}::uuid[])
  OR ${docAlias}.id = ANY($${first + 2}::uuid[])
  OR (
    $${first + 3}::uuid IS NOT NULL
    AND ${docAlias}.owner_id = $${first + 3}
    AND (
      ${spaceAlias}.org_node_id = ANY($${first + 4}::uuid[])
      OR ${docAlias}.space_id = ANY($${first + 5}::uuid[])
      OR ${docAlias}.id = ANY($${first + 6}::uuid[])
    )
  )
)`

export const docSeenParams = (v: DocVisibility) => [
  v.orgNodes,
  v.spaces,
  v.documents,
  v.userId,
  v.ownOrgNodes,
  v.ownSpaces,
  v.ownDocuments,
]

export interface SearchAccess {
  docs: DocVisibility
  spaces: SpaceVisibility
  orgs: string[]
  allowDocs: boolean
  allowSpaces: boolean
  allowComments: boolean
  allowOrgs: boolean
}

export function searchAccessOf(reader: Reader, tokenPermissions?: TokenPermissions): SearchAccess {
  const tokenAllows = (need: Parameters<typeof grants>[1]) =>
    tokenPermissions === undefined || grants(tokenPermissions, need)

  const docs = docVisibilityOf(reader)
  const spaces = spaceVisibilityOf(reader)
  const orgs = tokenAllows('access:read') ? [...grantedOrgNodes(reader.tree, reader.principal, 'org.read')] : []

  const hasDocs = docs.orgNodes.length > 0
    || docs.spaces.length > 0
    || docs.documents.length > 0
    || (docs.userId !== null && (docs.ownOrgNodes.length > 0 || docs.ownSpaces.length > 0 || docs.ownDocuments.length > 0))
  const hasSpaces = spaces.orgNodes.length > 0
    || spaces.spaces.length > 0
    || (spaces.userId !== null && (spaces.ownOrgNodes.length > 0 || spaces.ownSpaces.length > 0))

  return {
    docs,
    spaces,
    orgs,
    allowDocs: tokenAllows('docs:read') && hasDocs,
    allowSpaces: tokenAllows('spaces:read') && hasSpaces,
    allowComments: tokenAllows('comments:read') && hasDocs,
    allowOrgs: tokenAllows('access:read') && orgs.length > 0,
  }
}

export function availableSearchTypes(access: SearchAccess): SearchType[] {
  const types: SearchType[] = []
  if (access.allowDocs) types.push('document')
  if (access.allowSpaces) types.push('space')
  if (access.allowComments) types.push('comment')
  if (access.allowOrgs) types.push('org')
  return types
}

const quote = (value: string) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
const inClause = (field: string, values: readonly string[]) =>
  `${field} IN [${values.map(quote).join(', ')}]`

function docPlaceClause(v: DocVisibility): string | null {
  const parts: string[] = []
  if (v.orgNodes.length > 0) parts.push(inClause('orgNodeId', v.orgNodes))
  if (v.spaces.length > 0) parts.push(inClause('spaceId', v.spaces))
  if (v.documents.length > 0) parts.push(inClause('docId', v.documents))
  if (v.userId) {
    const ownPlaces: string[] = []
    if (v.ownOrgNodes.length > 0) ownPlaces.push(inClause('orgNodeId', v.ownOrgNodes))
    if (v.ownSpaces.length > 0) ownPlaces.push(inClause('spaceId', v.ownSpaces))
    if (v.ownDocuments.length > 0) ownPlaces.push(inClause('docId', v.ownDocuments))
    if (ownPlaces.length > 0) {
      parts.push(`(ownerId = ${quote(v.userId)} AND (${ownPlaces.join(' OR ')}))`)
    }
  }
  if (parts.length === 0) return null
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`
}

function spacePlaceClause(v: SpaceVisibility): string | null {
  const parts: string[] = []
  if (v.orgNodes.length > 0) parts.push(inClause('orgNodeId', v.orgNodes))
  if (v.spaces.length > 0) parts.push(inClause('spaceId', v.spaces))
  if (v.userId) {
    const ownPlaces: string[] = []
    if (v.ownOrgNodes.length > 0) ownPlaces.push(inClause('orgNodeId', v.ownOrgNodes))
    if (v.ownSpaces.length > 0) ownPlaces.push(inClause('spaceId', v.ownSpaces))
    if (ownPlaces.length > 0) {
      parts.push(`(ownerId = ${quote(v.userId)} AND (${ownPlaces.join(' OR ')}))`)
    }
  }
  if (parts.length === 0) return null
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`
}

function documentMeiliFilter(access: SearchAccess, spaceId?: string): string | null {
  if (!access.allowDocs) return null
  const place = docPlaceClause(access.docs)
  if (!place) return null
  const extra = spaceId ? ` AND spaceId = ${quote(spaceId)}` : ''
  return `(docType = "document" AND trashed = false AND ${place}${extra})`
}

function spaceMeiliFilter(access: SearchAccess): string | null {
  if (!access.allowSpaces) return null
  const place = spacePlaceClause(access.spaces)
  if (!place) return null
  return `(docType = "space" AND ${place})`
}

function commentMeiliFilter(access: SearchAccess, spaceId?: string): string | null {
  if (!access.allowComments) return null
  const place = docPlaceClause(access.docs)
  if (!place) return null
  const extra = spaceId ? ` AND spaceId = ${quote(spaceId)}` : ''
  return `(docType = "comment" AND trashed = false AND ${place}${extra})`
}

function orgMeiliFilter(access: SearchAccess): string | null {
  if (!access.allowOrgs || access.orgs.length === 0) return null
  return `(docType = "org" AND ${inClause('entityId', access.orgs)})`
}

export function globalSearchMeiliFilter(access: SearchAccess, type?: SearchType, spaceId?: string): string | null {
  if (type === 'document') return documentMeiliFilter(access, spaceId)
  if (type === 'space') return spaceMeiliFilter(access)
  if (type === 'comment') return commentMeiliFilter(access, spaceId)
  if (type === 'org') return orgMeiliFilter(access)

  const clauses = [
    documentMeiliFilter(access, spaceId),
    ...(spaceId ? [] : [spaceMeiliFilter(access), orgMeiliFilter(access)]),
    commentMeiliFilter(access, spaceId),
  ].filter((c): c is string => c !== null)

  return clauses.length === 0 ? null : clauses.join(' OR ')
}
