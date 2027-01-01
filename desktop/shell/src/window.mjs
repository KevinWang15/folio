// The app window and what its pages may do: stay on the server (policy.mjs), open everything else
// in the browser, show a page of its own when there is no server yet (Connect) or it doesn't answer
// (offline), and the keys and context menu a browser has. Its size and place are kept in `state`
// (store.mjs: window.json).
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BrowserWindow, Menu, app, clipboard, ipcMain, nativeTheme, screen, shell } from 'electron'
import { endsSignIn, isPage, navigation, opensExternally, pagePath, popup, serverUrl, startsSignIn } from './policy.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/** 'windows' or 'macos': how the window looks, and what the site is told (preload.cjs). */
export const platform = process.platform === 'darwin' ? 'macos' : 'windows'

/** Folio's page background (frontend/styles/_tokens.scss --fl-bg), for a window that isn't clear. */
const BACKGROUND = { light: '#f5f6f8', dark: '#101114' }

/**
 * The window's frame. On Windows it has none and is clear: the site draws all of it (its corners,
 * edge and title bar with the three buttons, which preload.cjs lends it); Windows still gives it
 * resize edges, snapping and maximizing. On macOS it keeps the system's traffic lights, centred in
 * the 40 px title strip the site draws (frontend/styles/window.scss), which leaves 80 px free for
 * them and moves the window.
 */
const frame = () => (platform === 'macos'
  ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 }, backgroundColor: BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'] }
  : { frame: false, transparent: true, backgroundColor: '#00000000' })

/** The window's own pages: Connect (no server yet) and offline (the server doesn't answer). */
export const PAGES = { connect: path.join(here, 'connect.html'), offline: path.join(here, 'offline.html') }
const OWN_PAGES = new Set(Object.values(PAGES).map(file => pathToFileURL(file).href))

export const isOwnPage = address => OWN_PAGES.has(String(address).split(/[?#]/)[0])

/** Whether `address` is the window's own page `file` (PAGES). */
export const isOwnPageFile = (address, file) => String(address).split(/[?#]/)[0] === pathToFileURL(file).href

/** What the page is told of its window (preload.cjs): maximized (or full screen) and focused. */
const stateOf = win => ({ maximized: win.isMaximized() || win.isFullScreen(), focused: win.isFocused() })

function reportState(win) {
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send('folio:window-state', stateOf(win))
  }
  for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur']) win.on(event, send)
}

/**
 * The window's buttons and state, for the server's pages and the window's own (preload.cjs):
 * minimize, maximize or restore, and close. `server()` is the server the window is on, or null.
 */
export function serveWindowButtons(server) {
  const allowed = contents => isOwnPage(contents.getURL()) || (server() !== null && isPage(server(), contents.getURL()))
  ipcMain.handle('folio:window-state', event => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win ? stateOf(win) : { maximized: false, focused: false }
  })
  ipcMain.on('folio:window', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !allowed(event.sender)) return
    if (action === 'minimize') win.minimize()
    else if (action === 'toggleMaximize') void (win.isMaximized() ? win.unmaximize() : win.maximize())
    else if (action === 'close') win.close()
  })
}

const webPreferences = () => ({
  preload: path.join(here, 'preload.cjs'),
  contextIsolation: true,
  sandbox: true,
  spellcheck: false,
  // What the bridge says of the app (preload.cjs).
  additionalArguments: [`--folio-version=${app.getVersion()}`, `--folio-platform=${platform}`],
})

/** Bounds from last time, if they're still on a screen. */
function savedBounds(bounds) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return { width: 1280, height: 860 }
  const visible = screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x < a.x + a.width - 80 && bounds.x + bounds.width > a.x + 80 && bounds.y >= a.y - 20 && bounds.y < a.y + a.height - 80)
  return visible ? bounds : { width: bounds.width, height: bounds.height }
}

/**
 * The window, hidden until shown. `server()` is the server it shows (null before Connect);
 * `words` are its menus' (words.mjs);
 * `keepOnClose()` says whether closing it only hides it (the native part brings it back);
 * `onServerLoaded()` runs after each full load of a page of the server.
 */
export function createWindow({ server, state, keepOnClose, onServerLoaded, log, words }) {
  const saved = state.read()
  const win = new BrowserWindow({
    ...savedBounds(saved.bounds),
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Folio',
    ...frame(),
    icon: path.join(here, '..', 'build', 'icon.png'),
    webPreferences: webPreferences(),
  })
  if (platform === 'windows') win.setMenu(null)
  reportState(win)
  if (saved.maximized) win.maximize()
  wire(win.webContents, { server, log, words })
  win.webContents.on('did-finish-load', () => {
    const at = server()
    if (at && isPage(at, win.webContents.getURL())) onServerLoaded()
  })

  let saving = null
  const save = () => {
    clearTimeout(saving)
    saving = setTimeout(() => {
      if (win.isDestroyed()) return
      state.write({ maximized: win.isMaximized(), ...(!win.isMaximized() && !win.isMinimized() && !win.isFullScreen() && { bounds: win.getBounds() }) })
    }, 400)
  }
  win.on('resize', save)
  win.on('move', save)
  win.on('close', event => {
    if (!keepOnClose()) return
    event.preventDefault()
    // A full-screen window on macOS leaves its own Space first, or the Space stays, empty.
    if (win.isFullScreen()) {
      win.once('leave-full-screen', () => win.hide())
      win.setFullScreen(false)
    } else {
      win.hide()
    }
  })
  win.on('app-command', (_, command) => {
    const history = win.webContents.navigationHistory
    if (command === 'browser-backward' && history.canGoBack()) history.goBack()
    if (command === 'browser-forward' && history.canGoForward()) history.goForward()
  })
  if (platform === 'macos') {
    // The window process has no Dock icon of its own (LSUIElement, package.json): the native part
    // lives in the menu bar. While the window shows, it has one, with Cmd+Tab and the menu bar's
    // app menu, as a window people work in should; hidden, the menu bar alone is the app again.
    win.on('show', () => void app.dock?.show())
    win.on('hide', () => app.dock?.hide())
  }
  return win
}

/**
 * The page's theme (preload.cjs reports it): the window's own pages, menus and, on macOS, its
 * background follow it, or the system when the page does.
 */
export function applyTheme(win, { theme, explicit }) {
  if (theme !== 'light' && theme !== 'dark') return
  nativeTheme.themeSource = explicit ? theme : 'system'
  if (platform === 'macos' && win && !win.isDestroyed()) win.setBackgroundColor(BACKGROUND[theme])
}

/** Reloads the page; on the offline page, the server page it couldn't load. */
export function reload(contents, ignoringCache = false) {
  if (!contents) return
  const current = contents.getURL()
  if (isOwnPage(current)) {
    const target = new URL(current).searchParams.get('url')
    if (target) return void contents.loadURL(target)
  }
  if (ignoringCache) contents.reloadIgnoringCache()
  else contents.reload()
}

/** Pages recording a shortcut (Settings → Desktop app): the keys are all theirs meanwhile. */
const recordingShortcut = new WeakSet()

/** Whether `contents` records a shortcut; while it does, neither the window's keys nor its menu's take any. */
export function setRecording(contents, on) {
  if (on) recordingShortcut.add(contents)
  else recordingShortcut.delete(contents)
  if (platform === 'macos' && !contents.isDestroyed()) contents.setIgnoreMenuShortcuts(on)
}

const zoom = (contents, by) => contents.setZoomLevel(by === 0 ? 0 : contents.getZoomLevel() + by)
const back = contents => contents.navigationHistory.canGoBack() && contents.navigationHistory.goBack()
const forward = contents => contents.navigationHistory.canGoForward() && contents.navigationHistory.goForward()

/** A browser's keys on Windows, where the window has no menu (macOS has its menu's, menu.mjs): [test, action]. */
const SHORTCUTS = [
  [i => (i.key === 'F5' && !i.ctrl) || (i.ctrl && !i.shift && i.key === 'r'), c => reload(c, false)],
  [i => (i.key === 'F5' && i.ctrl) || (i.ctrl && i.shift && i.key === 'r'), c => reload(c, true)],
  [i => i.alt && i.key === 'ArrowLeft', back],
  [i => i.alt && i.key === 'ArrowRight', forward],
  [i => i.key === 'F12' || (i.ctrl && i.shift && i.key === 'i'), c => c.toggleDevTools()],
  [i => i.ctrl && (i.key === '=' || i.key === '+'), c => zoom(c, 0.5)],
  [i => i.ctrl && i.key === '-', c => zoom(c, -0.5)],
  [i => i.ctrl && i.key === '0', c => zoom(c, 0)],
  [i => i.key === 'F11', c => { const w = BrowserWindow.fromWebContents(c); w?.setFullScreen(!w.isFullScreen()) }],
  [i => i.ctrl && i.key === 'w', c => BrowserWindow.fromWebContents(c)?.close()],
]

/** What the macOS menu's View and History items do (menu.mjs). */
export const browsing = { reload, back, forward, zoom }

function contextMenu(contents, params, words) {
  const groups = []
  if (params.linkURL) {
    groups.push([
      ...(opensExternally(params.linkURL) ? [{ label: words.openInBrowser, click: () => void shell.openExternal(params.linkURL) }] : []),
      { label: words.copyLink, click: () => clipboard.writeText(params.linkURL) },
    ])
  }
  if (params.isEditable) {
    groups.push([
      { role: 'cut', label: words.cut },
      { role: 'copy', label: words.copy },
      { role: 'paste', label: words.paste },
      { role: 'selectAll', label: words.selectAll },
    ])
  } else if (params.selectionText) {
    groups.push([{ role: 'copy', label: words.copy }])
  }
  const history = contents.navigationHistory
  groups.push([
    { label: words.back, enabled: history.canGoBack(), click: () => history.goBack() },
    { label: words.forward, enabled: history.canGoForward(), click: () => history.goForward() },
    { label: words.reload, click: () => reload(contents, false) },
  ])
  return Menu.buildFromTemplate(groups.flatMap((group, i) => (i === 0 ? group : [{ type: 'separator' }, ...group])))
}

/** Follows a navigation the window doesn't make itself (policy.mjs): a download with its session, or the browser. */
function follow(contents, verdict, url) {
  if (verdict === 'download') contents.downloadURL(url)
  else if (verdict === 'external') void shell.openExternal(url)
}

/** What a page of the window, or of one of the server's pop-ups, may do. */
function wire(contents, { server, log, words }) {
  // From the server's /oauth/login until it's back on the server, the identity provider's pages
  // stay in the window; no other page off the server does.
  let signingIn = false
  contents.on('did-start-navigation', details => {
    const at = server()
    if (at && details.isMainFrame && startsSignIn(at, details.url)) signingIn = true
  })
  contents.on('did-navigate', (_, url) => {
    const at = server()
    if (at && endsSignIn(at, url)) signingIn = false
  })
  contents.on('will-navigate', event => {
    const at = server()
    // The window's own pages lead only to the server (Connect's "Back to …", offline's retry).
    const verdict = at ? navigation(at, event.url, { signingIn }) : opensExternally(event.url) ? 'external' : 'deny'
    if (verdict === 'allow') return
    event.preventDefault()
    follow(contents, verdict, event.url)
  })
  contents.setWindowOpenHandler(({ url }) => {
    const at = server()
    const verdict = at ? popup(at, url) : opensExternally(url) ? 'external' : 'deny'
    if (verdict === 'allow') {
      return { action: 'allow', overrideBrowserWindowOptions: { ...frame(), webPreferences: webPreferences() } }
    }
    follow(contents, verdict, url)
    return { action: 'deny' }
  })
  contents.on('did-create-window', child => {
    if (platform === 'windows') child.setMenu(null)
    reportState(child)
    wire(child.webContents, { server, log, words })
  })
  contents.on('did-fail-load', (_, code, description, url, isMainFrame) => {
    const at = server()
    // -3: replaced by another navigation, not a failure.
    if (!isMainFrame || code === -3 || !at || !isPage(at, url)) return
    log('loading', url, 'failed:', code, description)
    void contents.loadFile(PAGES.offline, { query: { url, error: description } })
  })
  if (platform === 'windows') {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || recordingShortcut.has(contents)) return
      const keys = { key: input.key.length === 1 ? input.key.toLowerCase() : input.key, ctrl: input.control, shift: input.shift, alt: input.alt }
      const shortcut = SHORTCUTS.find(([test]) => test(keys))
      if (!shortcut) return
      event.preventDefault()
      shortcut[1](contents)
    })
  }
  contents.on('context-menu', (_, params) => contextMenu(contents, params, words).popup())
}

/** How long a first show waits for the page's first paint before it shows the window anyway. */
const FIRST_PAINT_WAIT_MS = 2500
/** Windows shown before: they show at once. */
const shown = new WeakSet()

/**
 * Shows `win`, loading `load()` first when it's given (an address, or a file of the window's own).
 * The first time, it waits for the page's first paint (up to 2.5 s), so the window opens on the
 * page, not on an empty frame.
 */
function show(win, load) {
  if (load) void load()
  const bringUp = () => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    // The native part handed this process the foreground (a shortcut, a menu click): take it.
    if (platform === 'macos') app.focus({ steal: true })
    win.show()
    win.focus()
  }
  if (shown.has(win)) return bringUp()
  shown.add(win)
  const timer = setTimeout(bringUp, FIRST_PAINT_WAIT_MS)
  win.once('ready-to-show', () => {
    clearTimeout(timer)
    bringUp()
  })
}

/** Shows `win` at `target` (a path of the server), loading it unless it's there already. */
export function present(win, server, target, { reload: fresh = false } = {}) {
  const at = pagePath(server, win.webContents.getURL())
  const wanted = typeof target === 'string' && target.startsWith('/') ? target : null
  const stale = !at || fresh || (wanted && wanted !== at)
  show(win, stale ? () => win.loadURL(serverUrl(server, wanted ?? at ?? '/')) : null)
}

/** Shows `win` at one of its own pages (PAGES), with `query`. */
export function presentPage(win, file, query = {}) {
  show(win, () => win.loadFile(file, { query }))
}

/** Whether `win` shows one of its own pages now. */
export const onOwnPage = win => isOwnPage(win.webContents.getURL())
