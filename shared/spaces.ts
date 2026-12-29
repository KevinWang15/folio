export type SpaceKind = 'wiki' | 'personal'

export interface SpaceSummary {
  id: string
  slug: string
  name: string
  description: string
  icon: string
  kind: SpaceKind
  orgNodeId: string | null
  orgPath: string[]
  ownerId: string | null
  ownerName: string | null
  docCount: number
  isFavorite: boolean
  canWrite: boolean
  canCreateDoc: boolean
  canReceiveDoc: boolean
  canManageAccess: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateSpaceRequest {
  name: string
  slug?: string
  description?: string
  icon?: string
  orgNodeId: string
}

export interface UpdateSpaceRequest {
  name?: string
  description?: string
  icon?: string
}

export const SPACES_PATH = '/api/spaces'
export const spacePath = (id: string) => `${SPACES_PATH}/${encodeURIComponent(id)}`
export const spaceTreePath = (id: string) => `${spacePath(id)}/tree`
