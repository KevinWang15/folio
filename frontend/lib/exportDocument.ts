import { msg } from '../i18n/messages.ts'
import { docPath } from '#shared/documents.ts'
import { rawFetch } from '../api.ts'
import { notify } from './notify.ts'

export async function exportDocument(
  doc: { id: string; title: string }, format: 'md' | 'html', shareRef?: string,
) {
  try {
    const qs = new URLSearchParams({ format })
    const res = await rawFetch(`${docPath(doc.id)}/export?${qs.toString()}`, { shareRef })
    if (!res.ok) {
      const errBody = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(errBody?.error || msg('Export failed (HTTP {status})', { status: res.status }))
    }
    downloadFile(await res.blob(), doc.title, format)
  } catch (err) {
    notify.error(err instanceof Error ? err.message : msg('Export failed.'))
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
