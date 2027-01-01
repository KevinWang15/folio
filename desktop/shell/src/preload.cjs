// Runs beside the window's pages, in their own world. It lends the server's pages
// `window.folioDesktop` (the window's buttons and state, the app's settings, and word of what
// changed: frontend/desktopApp.ts reads it), keeps `<html data-window="windows|macos">` and
// `data-window-state` ("maximized", "focused", both or neither, space-separated) for the site's
// title bar, and tells the window which theme the page shows, so the window's menus and
// background match. The window's own pages (Connect, offline) get the window's buttons too, and
// Connect its `window.folioDesktopPage.connect`. main.mjs and window.mjs check who asks.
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

// --- The page's theme -----------------------------------------------------------------------------

/** Folio's theme (frontend/lib/theme.ts): data-mdw-theme is the one shown, data-fl-theme the one chosen (none: the system's). */
function reportTheme() {
  const root = document.documentElement
  const theme = root?.getAttribute('data-mdw-theme')
  if (theme !== 'light' && theme !== 'dark') return
  const chosen = root.getAttribute('data-fl-theme')
  ipcRenderer.send('folio:theme', { theme, explicit: chosen === 'light' || chosen === 'dark' })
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
  aiChanged: () => ipcRenderer.send('folio:ai-changed'),
  notificationsChanged: () => ipcRenderer.send('folio:notifications-changed'),
})

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('folioDesktopPage', {
    /** Connect: finds the Folio server `address` names and opens it. Answers `{ server }` or `{ error, detail? }`. */
    connect: address => ipcRenderer.invoke('folio:connect', { address: String(address ?? '') }),
  })
}

showState()
window.addEventListener('DOMContentLoaded', () => {
  showState()
  reportTheme()
  new MutationObserver(reportTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mdw-theme', 'data-fl-theme'] })
})
