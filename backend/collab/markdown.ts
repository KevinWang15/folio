import { seedYDocFromMarkdown, yFragmentToMarkdown, Y } from 'markora/collab'
import { markdownCodec as codec } from '../markdown.ts'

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
