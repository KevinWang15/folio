export type DocumentType = 'doc' | 'folder'

export interface DocumentCapabilities {
  canRead: boolean
  canReview: boolean
  canComment: boolean
  canSuggest: boolean
  canWrite: boolean
  canDelete: boolean
  canShare: boolean
  canRestoreVersion: boolean
  canManageAccess: boolean
}

export interface DocumentTreeNode {
  id: string
  spaceId: string
  parentId: string | null
  sortOrder: number
  title: string
  icon: string | null
  docType: DocumentType
  isPinned: boolean
  updatedAt: string
  canCreateChild: boolean
  canDuplicate: boolean
  canDelete: boolean
  children: DocumentTreeNode[]
}

export interface DocumentSummary {
  id: string
  spaceId: string
  spaceName: string
  spaceKind: 'wiki' | 'personal'
  parentId: string | null
  title: string
  icon: string | null
  docType: DocumentType
  excerpt: string
  wordCount: number
  isPinned: boolean
  isFavorite: boolean
  ownerId: string
  ownerName: string
  updatedByName: string
  trashedAt: string | null
  createdAt: string
  updatedAt: string
  lastViewedAt?: string
}

export interface DocumentBreadcrumb {
  id: string
  title: string
  icon: string | null
}

export interface DocumentDetail extends DocumentSummary {
  coverUrl: string | null
  markdown: string
  yjsEpoch: number
  breadcrumbs: DocumentBreadcrumb[]
  capabilities: DocumentCapabilities
  openCommentCount: number
  versionCount: number
}

export interface CreateDocumentRequest {
  spaceId: string
  parentId?: string | null
  title?: string
  icon?: string | null
  docType?: DocumentType
  markdown?: string
  templateId?: string
}

export interface UpdateDocumentMetaRequest {
  title?: string
  icon?: string | null
  coverUrl?: string | null
  isPinned?: boolean
}

export interface MoveDocumentRequest {
  confirmAccessChange?: boolean
  targetSpaceId?: string
  targetParentId: string | null
  sortOrder?: number
}

export interface SaveDocumentContentRequest {
  markdown: string
  title?: string
  changeSummary?: string
  createSnapshot?: boolean
  /** Whole-document writes replace the room. Live editors must use WebSocket sync. */
  source?: 'editor' | 'api'
  /** Optional optimistic precondition for a whole-document replacement. */
  yjsEpoch?: number
}

export interface DocumentVersionSummary {
  id: string
  documentId: string
  versionNumber: number
  title: string
  label: string | null
  description: string | null
  isNamed: boolean
  changeSummary: string | null
  wordCount: number
  createdBy: string | null
  createdByName: string
  createdAt: string
}

export interface DocumentVersionDetail extends DocumentVersionSummary {
  markdown: string
}

export interface VersionDiffLine {
  type: 'context' | 'added' | 'removed'
  content: string
  oldLine: number | null
  newLine: number | null
}

export interface VersionDiffResponse {
  fromVersion: DocumentVersionSummary | null
  toVersion: DocumentVersionSummary | { versionNumber: 0; title: string; label: string }
  additions: number
  deletions: number
  lines: VersionDiffLine[]
}

export interface MentionCandidate {
  id: string
  handle: string
  name: string
}

export interface MentionResponse {
  items: MentionCandidate[]
}

export const COMMENT_MAX_LENGTH = 10_000

export interface CommentOverlap {
  mode: 'merge' | 'replace'
  threads: { id: string; updatedAt: string }[]
}

export interface CommentAnchor {
  textBefore: string
  textAfter: string
  offsetHint?: number
  epoch: number
  range?: { from: Record<string, unknown>; to: Record<string, unknown> }
}

export interface CommentMessageView {
  canEdit: boolean
  canDelete: boolean
  id: string
  threadId: string
  authorId: string | null
  authorName: string
  authorColor?: string
  body: string
  mentions: string[]
  createdAt: string
  updatedAt: string
}

export interface CommentThreadView {
  canChangeColor: boolean
  canDelete: boolean
  id: string
  documentId: string
  quoteText: string
  anchor: CommentAnchor | null
  color: string
  status: 'open' | 'resolved'
  createdBy: string | null
  createdByName: string
  createdAt: string
  updatedAt: string
  messages: CommentMessageView[]
}

export const SHARING_ROLES = ['viewer', 'reviewer', 'commenter', 'editor'] as const
export type SharingRole = (typeof SHARING_ROLES)[number]
export type ShareLinkScope = 'anyone' | 'signed_in'

export interface SharingScope {
  reach?: 'self' | 'subtree'
  excludedIds?: string[]
}

export interface SharedPage {
  id: string
  parentId: string | null
  title: string
}

export interface DocumentInvitation extends SharingScope {
  id: string
  role: SharingRole
  email: string
  expiresAt: string
}

export interface ShareLinkView extends SharingScope {
  id: string
  documentId: string
  tokenPreview: string
  role: SharingRole
  accessScope: ShareLinkScope
  hasPassword: boolean
  allowExport: boolean
  expiresAt: string | null
  revokedAt: string | null
  createdByName: string
  createdAt: string
}

export interface CreateShareLinkRequest extends SharingScope {
  role: SharingRole
  accessScope: ShareLinkScope
  password?: string | null
  allowExport?: boolean
  expiresInDays?: number | null
}

export interface CreatedShareLinkResponse {
  link: ShareLinkView
  token: string
  url: string
}

export interface DocumentTemplateView {
  id: string
  spaceId: string | null
  title: string
  description: string
  category: string
  icon: string
  markdown: string
  isSystem: boolean
  createdAt: string
}

export const DOCS_PATH = '/api/docs'
export const docPath = (id: string) => `${DOCS_PATH}/${encodeURIComponent(id)}`
export const docContentPath = (id: string) => `${docPath(id)}/content`
export const docVersionsPath = (id: string) => `${docPath(id)}/versions`
export const docMentionsPath = (id: string) => `${docPath(id)}/mentions`
export const docCommentsPath = (id: string) => `${docPath(id)}/comments`
export const docSharesPath = (id: string) => `${docPath(id)}/shares`
export const docAttachmentsPath = (id: string) => `${docPath(id)}/attachments`
export const TEMPLATES_PATH = '/api/templates'
export const FAVORITES_PATH = '/api/favorites'
export const SHARES_RESOLVE_PATH = '/api/shares/resolve'

export interface PendingInvitation extends DocumentInvitation {
  documentId: string
  title: string
  inviter: string
}

export interface SharingDetails {
  pages: SharedPage[]
  invitations: DocumentInvitation[]
  mailEnabled: boolean
}
