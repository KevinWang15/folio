import type { SearchType } from '#shared/search.ts'
import { grants, type TokenPermissions } from '#shared/tokens.ts'
import type { Reader } from './load.ts'
import { grantedDocuments, grantedOrgNodes, grantedSpaces } from './policy.ts'

export interface DocVisibility {
  userId: string | null
  orgNodes: string[]
  spaces: string[]
  documents: string[]
}

export interface SpaceVisibility {
  userId: string | null
  orgNodes: string[]
  spaces: string[]
}

export function spaceVisibilityOf({ tree, principal }: Reader): SpaceVisibility {
  return {
    userId: principal.userId,
    orgNodes: [...grantedOrgNodes(tree, principal, 'space.read')],
    spaces: [...grantedSpaces(principal, 'space.read')],
  }
}

export function docVisibilityOf({ tree, principal }: Reader): DocVisibility {
  return {
    userId: principal.userId,
    orgNodes: [...grantedOrgNodes(tree, principal, 'doc.read')],
    spaces: [...grantedSpaces(principal, 'doc.read')],
    documents: [...grantedDocuments(principal, 'doc.read')],
  }
}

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

  const hasDocs = docs.orgNodes.length > 0 || docs.spaces.length > 0 || docs.documents.length > 0 || docs.userId !== null
  const hasSpaces = spaces.orgNodes.length > 0 || spaces.spaces.length > 0 || spaces.userId !== null

  return {
    docs,
    spaces,
    orgs,
    allowDocs: tokenAllows('docs:read') && hasDocs,
    allowSpaces: tokenAllows('spaces:read') && hasSpaces,
    allowComments: tokenAllows('docs:read') && hasDocs,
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
  if (v.userId) parts.push(`ownerId = ${quote(v.userId)}`)
  if (parts.length === 0) return null
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`
}

function spacePlaceClause(v: SpaceVisibility): string | null {
  const parts: string[] = []
  if (v.orgNodes.length > 0) parts.push(inClause('orgNodeId', v.orgNodes))
  if (v.spaces.length > 0) parts.push(inClause('spaceId', v.spaces))
  if (v.userId) parts.push(`ownerId = ${quote(v.userId)}`)
  if (parts.length === 0) return null
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`
}

export function documentMeiliFilter(access: SearchAccess, spaceId?: string): string | null {
  if (!access.allowDocs) return null
  const place = docPlaceClause(access.docs)
  if (!place) return null
  const extra = spaceId ? ` AND spaceId = ${quote(spaceId)}` : ''
  return `(docType = "document" AND trashed = false AND ${place}${extra})`
}

export function spaceMeiliFilter(access: SearchAccess): string | null {
  if (!access.allowSpaces) return null
  const place = spacePlaceClause(access.spaces)
  if (!place) return null
  return `(docType = "space" AND ${place})`
}

export function commentMeiliFilter(access: SearchAccess, spaceId?: string): string | null {
  if (!access.allowComments) return null
  const place = docPlaceClause(access.docs)
  if (!place) return null
  const extra = spaceId ? ` AND spaceId = ${quote(spaceId)}` : ''
  return `(docType = "comment" AND trashed = false AND ${place}${extra})`
}

export function orgMeiliFilter(access: SearchAccess): string | null {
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
