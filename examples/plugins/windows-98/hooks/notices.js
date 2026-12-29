import { desktopShowing } from '../lib/presence.js'
import { showToast } from '../lib/Toasts.js'

// Folio's notices become message boxes on the desktop. On pages without a desktop, such as sign-in, Folio
// shows its own; because this doesn't always call next(), the manifest lists notices.toast in "replaces".
export function toast(notice, next) {
  if (!desktopShowing()) return next(notice)
  showToast(notice)
}
