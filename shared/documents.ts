type DocumentType = 'doc' | 'folder'

/** Server-evaluated controls shared by tree, drive and editor. Rechecked on mutation. */
export interface DocumentActionCapabilities {
  canWrite: boolean
  canDelete: boolean
  canShare: boolean
  canManageAccess: boolean
  canCreateChild: boolean
  canDuplicate: boolean
}

export interface DocumentCapabilities extends DocumentActionCapabilities {
  canRead: boolean
  canReview: boolean
  canComment: boolean
  canSuggest: boolean
  canRestoreVersion: boolean
}

export interface DocumentActionTarget extends Pick<DocumentSummary, 'id' | 'spaceId' | 'parentId' | 'title' | 'isFavorite'> {
  capabilities: DocumentActionCapabilities
}

export interface DocumentTreeNode extends DocumentActionTarget {
  sortOrder: number
  icon: string | null
  docType: DocumentType
  isPinned: boolean
  updatedAt: string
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

export type CommentTarget = 'document' | 'passage'

export interface CommentThreadView {
  target: CommentTarget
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

/** A share link's optional password, in characters once trimmed. */
export const SHARE_PASSWORD_LIMITS = { min: 8, max: 128 } as const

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
export const docVersionPath = (id: string, versionId: string) => `${docVersionsPath(id)}/${encodeURIComponent(versionId)}`
export const docVersionDiffPath = (id: string) => `${docVersionsPath(id)}/diff`
export const docExportPath = (id: string) => `${docPath(id)}/export`
export const docMentionsPath = (id: string) => `${docPath(id)}/mentions`
export const docCommentsPath = (id: string) => `${docPath(id)}/comments`
export const docSharesPath = (id: string) => `${docPath(id)}/shares`
export const docAttachmentsPath = (id: string) => `${docPath(id)}/attachments`
export const docSharingPath = (id: string) => `${docPath(id)}/sharing`
export const docPublishPath = (id: string) => `${docPath(id)}/publish`
export const docInvitationsPath = (id: string) => `${docPath(id)}/invitations`
export const INVITATIONS_PATH = '/api/invitations'
export const PENDING_INVITATIONS_PATH = `${INVITATIONS_PATH}/pending`
export const invitationPath = (id: string) => `${INVITATIONS_PATH}/${encodeURIComponent(id)}`
export const invitationAcceptPath = (id: string) => `${invitationPath(id)}/accept`
export const PUBLICATIONS_PATH = '/api/publications'
export const publicationPath = (id: string) => `${PUBLICATIONS_PATH}/${encodeURIComponent(id)}`
/** The largest Markdown body a page can hold, in bytes, however it is saved or imported. */
export const DOCUMENT_MAX_BYTES = 4 * 1024 * 1024
export const TEMPLATES_PATH = '/api/templates'
export type SidebarPin = Pick<DocumentSummary, 'id' | 'title'>
export const SIDEBAR_PINS_PATH = '/api/sidebar-pins'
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
