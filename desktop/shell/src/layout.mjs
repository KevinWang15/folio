// Where the app's windows go: which window a page opens in, where a new window is placed, and
// which windows come back at the next start. Pure, so all of it is tested (test/layout.test.mjs);
// windows.mjs applies it to the real windows.

/** A new window's size when there is nothing to take it from. */
export const DEFAULT_SIZE = { width: 1280, height: 860 }
/** How far each new window sits from the one it came from. */
export const CASCADE = 24

/** A page's path without its query and hash: two windows show the same page when these match. */
export const pageOnly = path => (typeof path === 'string' ? path.split(/[?#]/, 1)[0] || '/' : null)

/**
 * Which window opens `path`, for each way of asking:
 * - 'route' (the search box's Enter, a notification, `folio://open/…`, the tray): a window that
 *   already shows that page; otherwise the window used last, at that page; otherwise a new one.
 *   Without a path, it only shows the window used last.
 * - 'window' (the site's "Open in new window"): a window that shows that page, or a new one.
 * - 'new' (New Window, Ctrl/Cmd+click, "Open in New Window"): always a new one.
 *
 * `windows` are { id, path (the page it shows, or null), visible, usedAt } for each window; the
 * hidden one (the last window, closed) stands in for a new one, so it opens at once. `from` is the
 * window that asks, if one does: "Open in new window" from a page's own menu opens a second
 * window on it. Answers { action: 'focus' | 'navigate' | 'create', id? }.
 */
export function pickWindow(windows, path, mode = 'route', from = null) {
  const byUse = [...windows].filter(w => mode !== 'window' || w.id !== from).sort((a, b) => b.usedAt - a.usedAt)
  const hidden = byUse.find(w => !w.visible)
  const fresh = hidden ? { action: 'navigate', id: hidden.id } : { action: 'create' }
  const wanted = pageOnly(path)
  if (mode === 'new') return fresh
  const showing = wanted === null ? undefined : (byUse.find(w => w.visible && pageOnly(w.path) === wanted) ?? byUse.find(w => pageOnly(w.path) === wanted))
  if (showing) return { action: showing.visible ? 'focus' : 'navigate', id: showing.id }
  if (mode === 'window') return fresh
  const last = byUse.find(w => w.visible)
  if (last) return { action: wanted === null ? 'focus' : 'navigate', id: last.id }
  return fresh
}

/** Whether `bounds` are enough on one of the screens' work areas to be found and moved. */
export function onScreen(bounds, workAreas) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return false
  return workAreas.some(a =>
    bounds.x < a.x + a.width - 80 && bounds.x + bounds.width > a.x + 80 && bounds.y >= a.y - 20 && bounds.y < a.y + a.height - 80)
}

/**
 * Where a new window goes: 24 px right of and below `from` (the window used last), with its size,
 * within `workArea` (from's screen). When that would leave the screen, it starts again at the
 * work area's top left. Without `from`, the default size, centred.
 */
export function cascade(from, workArea) {
  const width = Math.min(from?.width ?? DEFAULT_SIZE.width, workArea.width)
  const height = Math.min(from?.height ?? DEFAULT_SIZE.height, workArea.height)
  if (!from) {
    return { x: Math.round(workArea.x + (workArea.width - width) / 2), y: Math.round(workArea.y + (workArea.height - height) / 2), width, height }
  }
  const x = from.x + CASCADE
  const y = from.y + CASCADE
  const fits = x + width <= workArea.x + workArea.width && y + height <= workArea.y + workArea.height
  return fits ? { x, y, width, height } : { x: workArea.x + CASCADE, y: workArea.y + CASCADE, width, height }
}

/**
 * The windows to reopen at start, from window.json's `session` ({ server, windows: [{ path,
 * bounds, maximized }] }, the one used last at the end): their pages on that server only, and at
 * least one window. Bounds no longer on a screen keep only their size.
 */
export function restore(session, server, workAreas) {
  const saved = session?.server === server && Array.isArray(session.windows) ? session.windows : []
  const windows = saved.slice(-20).map(w => ({
    path: typeof w?.path === 'string' && w.path.startsWith('/') && !w.path.startsWith('//') ? w.path : '/',
    bounds: onScreen(w?.bounds, workAreas) ? w.bounds : w?.bounds && Number.isFinite(w.bounds.width) ? { width: w.bounds.width, height: w.bounds.height } : null,
    maximized: w?.maximized === true,
  }))
  return windows.length > 0 ? windows : [{ path: '/', bounds: null, maximized: false }]
}
