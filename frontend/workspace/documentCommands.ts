import { msg } from '../i18n/messages.ts'
import { useNavigate } from 'react-router'
import {
  DOCS_PATH, docPath, FAVORITES_PATH, type CreateDocumentRequest, type DocumentActionTarget as Target,
  type DocumentDetail, type MoveDocumentRequest,
} from '#shared/documents.ts'
import { docPage } from '#shared/pages.ts'
import { api } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { copyToClipboard } from '../lib/utils.ts'
import { confirm } from '../ui/confirm.ts'
import { documentChanged } from './documentActions.ts'

export function documentLink(id: string) {
  return new URL(withBase(docPage(id)), location.origin).href
}

export async function copyDocumentLink(id: string) {
  if (await copyToClipboard(documentLink(id))) notify.success(msg('Link copied. Access is unchanged.'))
  else notify.error(msg('Could not copy the link.'))
}

export async function toggleFavorite(doc: Target) {
  const isFavorite = !doc.isFavorite
  await api(FAVORITES_PATH + '/doc/' + doc.id, { method: isFavorite ? 'PUT' : 'DELETE' })
  await documentChanged({ type: 'favorite', id: doc.id, spaceId: doc.spaceId, isFavorite })
  notify.success(isFavorite ? msg('Added to favorites') : msg('Removed from favorites'))
}

/** Renames a page. The server names a page with an empty title "Untitled". */
export async function renameDocument(id: string, title: string, shareRef?: string) {
  const updated = await api<DocumentDetail>(docPath(id), {
    method: 'PATCH', shareRef, body: { title: title.trim() },
  })
  await documentChanged({ type: 'renamed', id, spaceId: updated.spaceId, title: updated.title,
    updatedByName: updated.updatedByName, updatedAt: updated.updatedAt })
}

export async function moveDocument(doc: Target, request: MoveDocumentRequest) {
  const destination = await api<DocumentDetail>(docPath(doc.id) + '/move', { method: 'POST', body: request })
  await documentChanged({ type: 'moved', id: doc.id, spaceId: doc.spaceId, destination })
  notify.success(msg('Document moved'))
}

export async function trashDocument(doc: Target) {
  if (!await confirm({
    title: msg('Move to Trash?'), message: msg('Move “{title}” and all its subpages to Trash? You can restore them from Trash.', { title: doc.title }),
    confirmLabel: msg('Move to Trash'), tone: 'danger',
  })) return
  await api(docPath(doc.id), { method: 'DELETE' })
  await documentChanged({ type: 'trashed', id: doc.id, spaceId: doc.spaceId })
  notify.success(msg('Moved to Trash'))
}

export function useCreatePage() {
  const navigate = useNavigate()
  const open = async (created: DocumentDetail) => {
    await documentChanged({ type: 'created', id: created.id, spaceId: created.spaceId })
    navigate(docPage(created.id))
  }
  return {
    async create(request: CreateDocumentRequest) {
      await open(await api<DocumentDetail>(DOCS_PATH, { method: 'POST', body: request }))
    },
    async duplicate(id: string) {
      await open(await api<DocumentDetail>(docPath(id) + '/duplicate', { method: 'POST' }))
      notify.success(msg('Document duplicated'))
    },
  }
}
