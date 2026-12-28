import type { DocumentCapabilities, DocumentSummary } from './documents.ts'

export type DriveView = 'recent' | 'favorites' | 'shared' | 'trash'
export const DRIVE_SORTS = ['activity', 'updated', 'title', 'oldest'] as const
export const DRIVE_OWNERS = ['all', 'mine', 'others'] as const
export interface DriveQuery {
  counts?: 'home'
  q?: string
  owner?: typeof DRIVE_OWNERS[number]
  sort?: typeof DRIVE_SORTS[number]
  offset?: number
  limit?: number
}

export interface DriveDocument extends DocumentSummary {
  parentTitle: string | null
  needsParentRestore: boolean
  capabilities: DocumentCapabilities
  accessSource: 'personal' | 'workspace' | 'direct' | 'parent' | 'public'
  favoritedAt?: string
}

// Counts apply to the search across all pages, independently of the active tab.
export interface HomeCounts {
  recent: number
  owned: number
  shared: number
  favorites?: number
}

export interface DriveResult {
  homeCounts?: HomeCounts
  documents: DriveDocument[]
  hasMore: boolean
}

export const MANAGED_DOCUMENTS_PATH = '/api/permissions/documents'

// A summary of grants, never an input to authorization. Only grants anchored
// here are actionable. Inherited access changes at its source.
export interface ManagedDocument {
  id: string
  title: string
  spaceName: string
  parentTitle: string | null
  ownerName: string
  canShare: boolean
  workspace: boolean
  inherited: boolean
  managedSources: string[]
  published: boolean
  collaborators: { name: string; username: string | null }[]
  pendingInvitations: number
  links: number
  protectedLinks: number
  signedInLinks: number
  directLinks: string[]
  directPublications: string[]
  coversSubtree: boolean
}
