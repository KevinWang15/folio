import { msg } from '../i18n/messages.ts'
import { pickCollabColor } from 'markora/collab'
import type { MentionProvider } from 'markora/mentions'
import { docMentionsPath, type MentionResponse } from '#shared/documents.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'

/** Shared by the visual editor, Markdown source, comment composers, edits and replies. */
export function documentMentions(documentId: string, shareRef?: string): MentionProvider {
  const errorMessage = msg('Could not load collaborators')
  let reported = false
  return {
    emptyMessage: msg('No matching collaborators'),
    errorMessage,
    async search(query, signal) {
      // Open immediately on @. Coalesce subsequent keystrokes without caching access.
      if (query) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 120)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            resolve()
          }, { once: true })
        })
        signal.throwIfAborted()
      }
      try {
        const { items } = await api<MentionResponse>(`${docMentionsPath(documentId)}?q=${encodeURIComponent(query)}`, {
          signal, shareRef, cache: 'no-store',
        })
        reported = false
        return items.map(({ id, handle, name }) => ({
          id, handle, label: name, color: pickCollabColor(handle),
        }))
      } catch (error) {
        if (!signal.aborted && !reported) {
          notify.error(errorMessage)
          reported = true
        }
        throw error
      }
    },
  }
}
