import { SHORTCUTS_KEY } from './prefs.js'

// The shortcut IDs, cached for the synchronous-looking parts of hooks and kept current with storage.
let ids = new Set()
export const isShortcut = id => ids.has(id)
export async function watchShortcuts(ctx) {
  const apply = list => { ids = new Set((list ?? []).map(item => item.id)) }
  apply(await ctx.storage.get(SHORTCUTS_KEY))
  return ctx.storage.watch(SHORTCUTS_KEY, apply)
}
