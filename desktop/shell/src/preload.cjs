// Runs beside the window's pages, in their own world. It lends the server's pages
// `window.folioDesktop` (the window's buttons and state, the app's settings, and word of what
// changed: frontend/desktopApp.ts reads it), keeps `<html data-window="windows|macos">` and
// `data-window-state` ("maximized", "focused", both or neither, space-separated) for the site's
// title bar, and tells the window which theme and language the page shows, so the window's
// background and menus match. The window's own pages (Connect, offline) get the window's buttons
// too, and Connect its `window.folioDesktopPage.connect`. A test run's pages also get
// `window.folioDesktopTest` (main.mjs). main.mjs and window.mjs check who asks.
const { contextBridge, ipcRenderer } = require('electron')

/** `--folio-version=` and `--folio-platform=`, from window.mjs's webPreferences.additionalArguments. */
const argument = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
const version = argument('folio-version')
const platform = argument('folio-platform') === 'macos' ? 'macos' : 'windows'

// --- The window's state ---------------------------------------------------------------------------

let state = null
const listeners = new Set()

function showState() {
  const root = document.documentElement
  if (!root) return
  root.setAttribute('data-window', platform)
  if (state) root.setAttribute('data-window-state', [state.maximized && 'maximized', state.focused && 'focused'].filter(Boolean).join(' '))
}

function setState(next) {
  state = { maximized: Boolean(next?.maximized), focused: Boolean(next?.focused) }
  showState()
  for (const listener of listeners) listener({ ...state })
}

ipcRenderer.invoke('folio:window-state').then(setState, () => {})
ipcRenderer.on('folio:window-state', (_, next) => setState(next))

// --- The page's theme and language -----------------------------------------------------------------

/**
 * Folio's theme (frontend/lib/theme.ts: data-mdw-theme is the one shown, data-fl-theme the one
 * chosen, none for the system's) and the page's language (<html lang>, which the context menu speaks).
 */
function reportPage() {
  const root = document.documentElement
  if (!root) return
  const theme = root.getAttribute('data-mdw-theme')
  const chosen = root.getAttribute('data-fl-theme')
  ipcRenderer.send('folio:page', {
    theme: theme === 'light' || theme === 'dark' ? theme : null,
    explicit: chosen === 'light' || chosen === 'dark',
    lang: root.lang || null,
  })
}

// --- The bridge -----------------------------------------------------------------------------------

/** Asks the app of its settings (main.mjs): the settings, or an Error with the native part's reason. */
async function settings(method, params) {
  const answer = await ipcRenderer.invoke('folio:settings', { method, params })
  if (answer?.error) throw new Error(answer.error)
  return answer?.settings
}

contextBridge.exposeInMainWorld('folioDesktop', {
  version,
  platform,
  window: {
    minimize: () => ipcRenderer.send('folio:window', 'minimize'),
    toggleMaximize: () => ipcRenderer.send('folio:window', 'toggleMaximize'),
    close: () => ipcRenderer.send('folio:window', 'close'),
    /** Calls `cb` with the window's state now (once known) and at each change; answers a function that stops. */
    onState(cb) {
      if (typeof cb !== 'function') return () => {}
      listeners.add(cb)
      if (state) cb({ ...state })
      return () => listeners.delete(cb)
    },
  },
  settings: {
    get: () => settings('get'),
    /** Any of `{ shortcut, startAtLogin, notifications }`, applied at once. */
    set: patch => settings('set', patch),
    /** While Settings records a shortcut, the native part lets go of its own, and the window of its keys. */
    recording: on => settings('recording', { on: on === true }).then(() => undefined),
    /** Signs out of this server and shows Connect. */
    changeServer: () => settings('changeServer').then(() => undefined),
  },
  /** Opens a path of Folio's in a new window, or brings up a window that shows it already. */
  openWindow: target => ipcRenderer.send('folio:open-window', String(target ?? '')),
  aiChanged: () => ipcRenderer.send('folio:ai-changed'),
  notificationsChanged: () => ipcRenderer.send('folio:notifications-changed'),
})

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('folioDesktopPage', {
    /** Connect: finds the Folio server `address` names and opens it. Answers `{ server }` or `{ error, detail? }`. */
    connect: address => ipcRenderer.invoke('folio:connect', { address: String(address ?? '') }),
  })
}

if (process.argv.includes('--folio-test')) {
  contextBridge.exposeInMainWorld('folioDesktopTest', {
    /** `action` with `params` (main.mjs's test controls): click, key, closeMenu, windows, focus, close, resize, capture, quit. */
    call: (action, params = {}) => ipcRenderer.invoke('folio:test', { ...params, action }),
  })
}

showState()
window.addEventListener('DOMContentLoaded', () => {
  showState()
  reportPage()
  new MutationObserver(reportPage).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mdw-theme', 'data-fl-theme', 'lang'] })
})
