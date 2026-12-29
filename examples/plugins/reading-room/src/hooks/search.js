import { isShortcut } from '../shortcuts.js'

// Pages in your shortcuts come first in Ctrl+K search results.
export async function results(input, next) {
  const results = await next(input)
  const pinned = hit => isShortcut(hit.documentId ?? hit.id)
  return { ...results, hits: [...results.hits.filter(pinned), ...results.hits.filter(hit => !pinned(hit))] }
}
