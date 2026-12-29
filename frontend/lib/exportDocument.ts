import { msg } from '../i18n/messages.ts'
import { docExportPath } from '#shared/documents.ts'
import { ApiError, errorAnswer, errorMessage, rawFetch } from '../api.ts'
import { notify } from './notify.ts'

export async function exportDocument(
  doc: { id: string; title: string }, format: 'md' | 'html', shareRef?: string,
) {
  try {
    const qs = new URLSearchParams({ format })
    const res = await rawFetch(`${docExportPath(doc.id)}?${qs.toString()}`, { shareRef })
    if (!res.ok) throw new ApiError(res.status, errorAnswer(await res.json().catch(() => null)))
    downloadFile(await res.blob(), doc.title, format)
  } catch (err) {
    notify.error(errorMessage(err, msg('Export failed.')))
  }
}

export function downloadFile(blob: Blob, title: string, format: 'md' | 'html') {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const safeName = (title || 'document').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 120) || 'document'
  a.href = url
  a.download = `${safeName}.${format}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5_000)
}
