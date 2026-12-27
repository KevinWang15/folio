import { docPath } from '#shared/documents.ts'
import { rawFetch } from '../api.ts'
import { notify } from './notify.ts'

export async function exportDocument(
  doc: { id: string; title: string }, format: 'md' | 'html', shareToken?: string, sharePassword?: string,
) {
  try {
    const qs = new URLSearchParams({ format })
    const headers: Record<string, string> = {}
    if (shareToken) headers['X-Share-Token'] = shareToken
    if (sharePassword) headers['X-Share-Password'] = sharePassword
    const res = await rawFetch(`${docPath(doc.id)}/export?${qs.toString()}`, { headers })
    if (!res.ok) {
      const errBody = await res.json().catch(() => null) as { error?: string } | null
      throw new Error(errBody?.error || `Export failed (HTTP ${res.status})`)
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeName = (doc.title || 'document').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 120) || 'document'
    a.href = url
    a.download = `${safeName}.${format}`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5_000)
  } catch (err) {
    notify.error(err instanceof Error ? err.message : 'Export failed.')
  }
}
