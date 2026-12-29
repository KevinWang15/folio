import { say } from '../bubble.js'
import { prefs } from '../prefs.js'

// Success and info notifications come from Inkling's bubble. Warnings and errors keep Folio's own toast,
// so this hook calls next() for them; it is declared in "replaces" because it doesn't always.
export function toast(notice, next) {
  if (!prefs().notices || notice.tone === 'warning' || notice.tone === 'error') return next(notice)
  say(notice.message, { tone: notice.tone === 'success' ? 'success' : 'info', ms: 5000 })
}
