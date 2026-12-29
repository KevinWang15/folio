import { SOUNDS_KEY } from './prefs.js'
import { listenForKeys } from './sounds.js'

// Key sounds follow the setting, including changes made while the plugin runs.
export async function activate(ctx) {
  let stop = null
  const apply = on => {
    if (on && !stop) stop = listenForKeys()
    if (!on && stop) { stop(); stop = null }
  }
  apply(Boolean(await ctx.storage.get(SOUNDS_KEY)))
  const unwatch = ctx.storage.watch(SOUNDS_KEY, value => apply(Boolean(value)))
  return () => { unwatch(); apply(false) }
}
