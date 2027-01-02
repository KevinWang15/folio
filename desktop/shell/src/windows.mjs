// The app's Folio windows, all in one session (one sign-in): which window a page opens in, where a
// new one goes, what closing one does, and which come back at the next start (layout.mjs decides;
// window.json keeps them). Closing the last window hides it, so the next one opens at once; Quit
// closes them all.
import { BrowserWindow, app, nativeTheme, screen } from 'electron'
import { cascade, pickWindow, restore } from './layout.mjs'
import { serverAddress } from './policy.mjs'
import { PAGES, createWindow, pageOf, platform, present, presentPage, reloadForUpdate } from './window.mjs'

/**
 * The windows. `server()` is the server they show (null before Connect); `store` window.json;
 * `keepLast()` whether closing the last window only hides it (the native part brings it back);
 * `actions` and `onServerLoaded` as window.mjs's createWindow takes them.
 */
export function windows({ server, store, keepLast, actions, onServerLoaded, log }) {
  /** Each window's last use, for "the window used last". */
  const used = new Map()
  /** Windows a new deployment should reload, the next time they're hidden or shown. */
  const stale = new WeakSet()
  /** Windows whose update reload waits for their page's unsaved changes (said once in the log). */
  const waiting = new WeakSet()
  /**
   * The last window, closed: hidden, kept for the next one to open at once. Every other window is
   * open, shown or about to be (waiting for its first paint), or hidden with the app (macOS's Hide).
   */
  const parked = new WeakSet()
  let clock = 0
  let quitting = false
  const stored = store.read()
  let theme = stored.theme ?? null
  // The theme the pages showed last, until a page says: Connect and the first paint follow it, so a
  // dark Folio doesn't open white.
  if (theme) nativeTheme.themeSource = stored.explicit ? theme : 'system'

  const all = () => [...used.keys()].filter(win => !win.isDestroyed())
  const open = () => all().filter(win => !parked.has(win))
  const byUse = () => all().sort((a, b) => used.get(b) - used.get(a))
  const touch = win => used.set(win, ++clock)

  /** The Dock icon on macOS while any window shows (the app is a menu bar app otherwise: LSUIElement). */
  function updateDock() {
    if (platform !== 'macos') return
    if (open().length > 0) void app.dock?.show()
    else app.dock?.hide()
  }

  let saving = null
  /** Keeps the windows to reopen: the open ones (or the parked last one), the one used last at the end. */
  function save() {
    clearTimeout(saving)
    saving = setTimeout(saveNow, 400)
  }
  function saveNow() {
    clearTimeout(saving)
    const at = server()
    if (quitting || !at) return
    const shown = open()
    const kept = (shown.length > 0 ? shown : all()).sort((a, b) => used.get(a) - used.get(b))
    const entries = kept.flatMap(win => {
      const path = pageOf(win, at)
      if (!path) return []
      const maximized = win.isMaximized() || win.isFullScreen()
      return [{ path, bounds: maximized ? win.getNormalBounds() : win.getBounds(), maximized }]
    })
    if (entries.length > 0) store.write({ session: { server: serverAddress(at), windows: entries } })
  }

  function make({ bounds, maximized = false }) {
    const win = createWindow({ bounds, maximized, theme, server, actions, onServerLoaded, log })
    touch(win)
    win.on('focus', () => {
      touch(win)
      save()
    })
    for (const event of ['resize', 'move', 'maximize', 'unmaximize']) win.on(event, save)
    win.webContents.on('did-navigate', save)
    win.webContents.on('did-finish-load', () => waiting.delete(win))
    win.webContents.on('did-navigate-in-page', save)
    win.on('show', () => {
      parked.delete(win)
      updateDock()
    })
    win.on('hide', () => {
      if (stale.has(win)) reloadNow(win)
    })
    win.on('close', event => {
      if (quitting || !keepLast() || open().some(other => other !== win)) return
      // The last window: hidden, not closed, so the next opens at once.
      event.preventDefault()
      saveNow()
      parked.add(win)
      updateDock()
      // A full-screen window on macOS leaves its own Space first, or the Space stays, empty.
      if (win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide())
        win.setFullScreen(false)
      } else {
        win.hide()
      }
    })
    win.on('closed', () => {
      used.delete(win)
      updateDock()
      save()
    })
    return win
  }

  /** A new window: cascaded from the window used last, on its screen. */
  function fresh() {
    const from = byUse().find(win => !parked.has(win))
    const bounds = from ? (from.isMaximized() ? from.getNormalBounds() : from.getBounds()) : null
    const display = from ? screen.getDisplayMatching(bounds) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    return make({ bounds: cascade(bounds, display.workArea) })
  }

  function reloadNow(win) {
    stale.delete(win)
    if (!waiting.has(win)) log('a new version of Folio is out: reloading a window')
    reloadForUpdate(win, () => {
      // The next check tries again, once the server has the changes.
      if (!waiting.has(win)) log('the window has changes not saved yet: it reloads once they are')
      waiting.add(win)
    })
  }

  return {
    all,
    /** The window used last, or a new one. */
    current: () => byUse()[0] ?? fresh(),

    /** The window `open` uses for `path` in `mode` (layout.mjs pickWindow; `from` the window that asks), shown there. */
    open(path, mode = 'route', from = null) {
      const at = server()
      if (!at) return this.connect(null)
      const choice = pickWindow(byUse().map(win => ({ id: win.id, path: pageOf(win, at), visible: !parked.has(win), usedAt: used.get(win) })), path, mode, from?.id ?? null)
      const win = choice.action === 'create' ? fresh() : BrowserWindow.fromId(choice.id)
      parked.delete(win)
      const target = choice.action === 'focus' ? null : mode === 'new' ? (path ?? '/') : path
      const reload = stale.has(win)
      stale.delete(win)
      touch(win)
      present(win, at, choice.action === 'create' && !target ? '/' : target, { reload })
      return win
    },

    /** Connect, in the window used last, filled in with `prefill`, and the server to go back to. */
    connect(prefill) {
      const query = {}
      if (typeof prefill === 'string' && prefill !== '') query.server = prefill
      const at = server()
      if (at) query.current = serverAddress(at)
      const win = this.current()
      touch(win)
      presentPage(win, PAGES.connect, query)
      return win
    },

    /** At start: the windows from last time on this server, or one. Answers them, the one used last at the end. */
    restore() {
      const at = server()
      const saved = restore(store.read().session, at ? serverAddress(at) : null, screen.getAllDisplays().map(d => d.workArea))
      if (!at) return [this.current()]
      return saved.map(entry => {
        const bounds = entry.bounds?.x !== undefined ? entry.bounds : cascade(entry.bounds ? { ...entry.bounds, x: 0, y: 0 } : null, screen.getPrimaryDisplay().workArea)
        const win = make({ bounds, maximized: entry.maximized })
        present(win, at, entry.path)
        return win
      })
    },

    /** Leaves the server: one window stays, for Connect. */
    closeAllButOne() {
      const [keep, ...rest] = byUse()
      for (const win of rest) win.destroy()
      return keep
    },

    /** Reloads every window but `except` (after a sign-in or sign-out in it). */
    reloadOthers(except) {
      for (const win of all()) if (win.webContents !== except && !win.isDestroyed()) win.webContents.reload()
    },

    /** A new deployment for `list`: hidden windows reload now, the others the next time they hide or open. */
    markStale(list) {
      for (const win of list) {
        if (win.isVisible()) stale.add(win)
        else reloadNow(win)
      }
    },

    /** Whether any window is open (not the parked last one). */
    anyOpen: () => open().length > 0,

    /** The pages' theme, and whether it was chosen (not the system's), for the next start and windows. */
    setTheme(next, explicit) {
      if (next === theme && explicit === stored.explicit) return
      theme = next
      stored.explicit = explicit
      store.write({ theme, explicit })
    },

    /** Quitting: keeps the windows as they are now, and lets them all close. */
    quit() {
      saveNow()
      quitting = true
    },
  }
}
