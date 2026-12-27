import { createMarkdownEditorCodec } from 'markora'
import { seedYDocFromMarkdown, yFragmentToMarkdown, Y } from 'markora/collab'
import { createMentionsExtension } from 'markora/mentions'
import { createSuggestionsExtension } from 'markora/suggestions'
import { defineMarkdownEditorExtension } from 'markora/extension-api'
import { attachmentDefinition } from '#shared/attachmentSchema.ts'

// Compile only the schema and Markdown contributors used by FolioEditor.
// Do not mount a DOM editor or run browser plugins on the server.
const codec = createMarkdownEditorCodec({
  extensions: [
    createSuggestionsExtension({ markdownMode: 'original' }),
    createMentionsExtension({ items: () => [] }),
    defineMarkdownEditorExtension(attachmentDefinition()),
  ],
})

export function loadRoomDocument(state: Buffer | null, markdown: string): Y.Doc {
  const doc = new Y.Doc()
  if (state?.length) {
    Y.applyUpdate(doc, state)
  } else if (markdown) {
    // Seed once per epoch with stable IDs, even if a read-only room disappears
    // before an offline peer sends its first change.
    const seed = new Y.Doc()
    try {
      seed.clientID = 0
      if (!seedYDocFromMarkdown(codec, seed, markdown)) throw new Error('Failed to seed the shared document')
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed))
    } finally {
      seed.destroy()
    }
  }
  return doc
}

export function roomMarkdown(doc: Y.Doc): string {
  return yFragmentToMarkdown(codec, doc)
}
