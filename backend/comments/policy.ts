import type { CommentStatus, CommentTarget } from '#shared/documents.ts'
import { authorizeReview } from '../access/authorize.ts'
import type { Reader } from '../access/load.ts'
import { can, onDocument } from '../access/policy.ts'

/** A quote remains a passage target even if the text can no longer be located. */
export function commentTarget(quoteText: string | undefined): CommentTarget {
  return quoteText?.trim() ? 'passage' : 'document'
}

/** The same decisions guard writes and describe available controls to the caller. */
export function commentPolicy(reader: Reader, doc: Parameters<typeof onDocument>[0] & { ownerId: string }) {
  authorizeReview(reader, doc)
  const target = onDocument(doc)
  const has = (permission: 'doc.comment' | 'doc.write' | 'doc.delete') =>
    can(reader.tree, reader.principal, permission, target, { ownerId: doc.ownerId })
  const canComment = has('doc.comment')
  const canModerate = canComment && (has('doc.write') || has('doc.delete'))
  const owns = (id: string | null) => id !== null && id === reader.principal.userId
  const canRemove = (id: string | null) => canComment && (owns(id) || canModerate)
  return {
    canComment,
    thread: (creator: string | null, status: CommentStatus, target: CommentTarget) => ({
      target,
      canDelete: canRemove(creator),
      canChangeColor: target === 'passage' && status === 'open' && canRemove(creator),
    }),
    message: (author: string | null, status: CommentStatus) => ({
      canEdit: status === 'open' && canComment && owns(author),
      canDelete: status === 'open' && canRemove(author),
    }),
  }
}
