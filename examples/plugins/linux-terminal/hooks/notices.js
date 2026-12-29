import { NOTICE, terminalShowing } from '../components/presence.js'

// Folio's notices print in the terminal. On pages without it, such as sign-in, Folio shows its own;
// because this doesn't always call next(), the manifest lists notices.toast in "replaces".
export function toast(notice, next, ctx) {
  if (!terminalShowing()) return next(notice)
  ctx.events.emit(NOTICE, notice.message)
}
