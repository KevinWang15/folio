import { createMarkdownEditorCodec } from 'markora'
import { createMentionsExtension } from 'markora/mentions'
import { createSuggestionsExtension } from 'markora/suggestions'
import { defineMarkdownEditorExtension } from 'markora/extension-api'
import { attachmentDefinition } from '#shared/attachmentSchema.ts'

// Compile only the schema and Markdown contributors used by FolioEditor.
// Do not mount a DOM editor or run browser plugins on the server.
export const markdownCodec = createMarkdownEditorCodec({
  extensions: [
    createSuggestionsExtension({ markdownMode: 'original' }),
    createMentionsExtension({ items: () => [] }),
    defineMarkdownEditorExtension(attachmentDefinition()),
  ],
})

// Only notify for mentions that render as mentions in the message. Code,
// file names and link destinations are not a way to address another user.
export function commentMentionHandles(markdown: string): string[] {
  if (!markdown.includes('@')) return []
  const handles = new Map<string, string>()
  markdownCodec.parse(markdown)?.descendants(node => {
    if (node.type.name !== 'mention') return
    const handle = String(node.attrs.handle)
    const key = handle.toLowerCase()
    if (!handles.has(key)) handles.set(key, handle)
  })
  return [...handles.values()]
}
