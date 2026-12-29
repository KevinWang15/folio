import { watchPrefs } from './prefs.js'

export function activate(ctx) {
  return watchPrefs(ctx)
}
