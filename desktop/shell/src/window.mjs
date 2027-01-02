// A Folio window and what its pages may do: stay on the server (policy.mjs), open everything else
// in the browser, show a page of its own when there is no server yet (Connect) or it doesn't answer
// (offline), the keys and the context menu a browser has (contextmenu.mjs), and Ctrl/Cmd+click or
// middle-click for a new window. windows.mjs keeps the windows: where they go, which one a page
// opens in, and which come back at the next start.
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, session, shell } from 'electron'
import { menuFor } from './contextmenu.mjs'
import { endsSignIn, isPage, navigation, opensExternally, pagePath, popup, serverUrl, startsSignIn } from './policy.mjs'
import { wordsFor } from './words.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/** 'windows' or 'macos': how the window looks, and what the site is told (preload.cjs). */
export const platform = process.platform === 'darwin' ? 'macos' : 'windows'

/** A test run's folder (FOLIO_SHELL_TEST): its context menus are written there, and its pages get test controls (preload.cjs). */
export const testDir = process.env.FOLIO_SHELL_TEST || null

/** The platform the pages are told: a test run may ask for macOS's (FOLIO_SHELL_TEST_PLATFORM), to capture the site's macOS title bar. */
const pagePlatform = testDir && process.env.FOLIO_SHELL_TEST_PLATFORM === 'macos' ? 'macos' : platform

/** Folio's page background (frontend/styles/_tokens.scss --fl-bg), for a window that isn't clear. */
export const BACKGROUND = { light: '#f5f6f8', dark: '#101114' }

/**
 * The window's frame. On Windows it has none and is clear: the site draws all of it (its corners,
 * edge and title bar with the three buttons, which preload.cjs lends it); Windows still gives it
 * resize edges, snapping and maximizing. On macOS it keeps the system's traffic lights, centred in
 * the 40 px title strip the site draws (frontend/styles/window.scss), which leaves 80 px free for
 * them and moves the window. `theme` is the one the pages showed last, for the background before
 * the first paint.
 */
const frame = theme => (platform === 'macos'
  ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 }, backgroundColor: BACKGROUND[theme ?? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')] }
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
 * minimize, maximize or restore, and close. `server()` is the server the windows show, or null.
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
  // Spelling in editable fields, with the system's languages (main.mjs) and the context menu's suggestions.
  spellcheck: true,
  // What the bridge says of the app (preload.cjs).
  additionalArguments: [`--folio-version=${app.getVersion()}`, `--folio-platform=${pagePlatform}`, ...(testDir ? ['--folio-test'] : [])],
})

/** The smallest a window gets: the site's narrowest layout with its sidebar. */
export const MIN_SIZE = { width: 720, height: 520 }

/**
 * A Folio window, hidden until shown, at `bounds` (from windows.mjs). `server()` is the server it
 * shows (null before Connect); `actions` are what its pages ask of the app: `open(path, mode)`
 * (a page in another window: windows.mjs's modes), `newWindow()`, `searchFolio(query)`;
 * `onServerLoaded(win)` runs after each full load of a page of the server.
 */
export function createWindow({ bounds, maximized, theme, server, actions, onServerLoaded, log }) {
  const win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: 'Folio',
    ...frame(theme),
    icon: path.join(here, '..', 'build', 'icon.png'),
    webPreferences: webPreferences(),
  })
  if (platform === 'windows') win.setMenu(null)
  reportState(win)
  if (maximized) win.maximize()
  wire(win.webContents, { server, actions, log })
  win.webContents.on('did-finish-load', () => {
    const at = server()
    if (at && isPage(at, win.webContents.getURL())) onServerLoaded(win)
  })
  // The window's title is its page's (the site sets document.title to the page's title in the app);
  // the window's own pages are Folio's.
  win.on('page-title-updated', (event, title) => {
    if (isOwnPage(win.webContents.getURL()) || !title) {
      event.preventDefault()
      win.setTitle('Folio')
    }
  })
  win.on('app-command', (_, command) => {
    const history = win.webContents.navigationHistory
    if (command === 'browser-backward' && history.canGoBack()) history.goBack()
    if (command === 'browser-forward' && history.canGoForward()) history.goForward()
  })
  return win
}

/**
 * The page's theme and language (preload.cjs reports them): the window's own pages, menus and, on
 * macOS, its background follow the theme, or the system's when the page does; the context menu
 * speaks the language.
 */
export function applyPage(win, { theme, explicit, lang }) {
  if (typeof lang === 'string' && win && !win.isDestroyed()) languages.set(win.webContents, lang)
  if (theme !== 'light' && theme !== 'dark') return
  if (!forcedTheme) nativeTheme.themeSource = explicit ? theme : 'system'
  if (platform === 'macos' && win && !win.isDestroyed()) win.setBackgroundColor(BACKGROUND[theme])
}

/** Each page's language, as it last said (<html lang>). */
const languages = new WeakMap()

/** A test run's theme (the theme control), which the pages' own reports don't change. */
let forcedTheme = null

/** Shows every page in `theme` ('light' or 'dark'), as the system would, for a test run's captures. */
export function forceTheme(theme) {
  forcedTheme = theme
  nativeTheme.themeSource = theme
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

/**
 * Pages reloading for a new deployment (windows.mjs's reloadForUpdate), with what to do when the page
 * won't be left: Folio's editor refuses while a change isn't confirmed by the server yet.
 */
const updating = new WeakMap()

/** Reloads `win` for a new deployment; `blocked()` runs instead when its page has unsaved changes. */
export function reloadForUpdate(win, blocked) {
  updating.set(win.webContents, blocked)
  win.webContents.reload()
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

/** What the macOS menu's View and History items do (menu.mjs). */
export const browsing = { reload, back, forward, zoom }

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
  [i => i.ctrl && !i.shift && i.key === 'n', (_, actions) => actions.newWindow()],
]

/** What each context-menu item does (contextmenu.mjs ids), in `contents`. */
function runMenuItem(item, contents, params, { server, actions }) {
  const at = server()
  switch (item.id.split(':')[0]) {
    case 'suggestion': return contents.replaceMisspelling(item.word)
    case 'add-to-dictionary': return contents.session.addWordToSpellCheckerDictionary(item.word)
    case 'search-folio': return actions.searchFolio(item.query)
    case 'look-up': return contents.showDefinitionForSelection()
    case 'open-link': return at && void contents.loadURL(serverUrl(at, pagePath(at, item.url) ?? '/'))
    case 'open-link-new-window': return at && actions.open(pagePath(at, item.url), 'new')
    case 'download-link':
    case 'save-image': return contents.downloadURL(item.url)
    case 'open-link-browser':
    case 'open-page-browser': return void shell.openExternal(item.url)
    case 'copy-link':
    case 'copy-address':
    case 'copy-image-address':
    case 'copy-page-link': return clipboard.writeText(item.text)
    case 'copy-image': return contents.copyImageAt(params.x, params.y)
    case 'back': return back(contents)
    case 'forward': return forward(contents)
    case 'reload': return reload(contents, false)
    case 'inspect': return contents.inspectElement(params.x, params.y)
  }
}

/** The last context menu open, for a test run to close (closeMenu). */
let openMenu = null

function showContextMenu(contents, params, context) {
  const history = contents.navigationHistory
  const template = menuFor(params, {
    server: context.server(),
    words: wordsFor(languages.get(contents) ?? app.getLocale()),
    history: { canGoBack: history.canGoBack(), canGoForward: history.canGoForward() },
    ownPage: isOwnPage(contents.getURL()),
    platform,
    dev: !app.isPackaged,
  })
  if (testDir) {
    const items = template.map(item => (item.type === 'separator' ? { type: 'separator' } : { id: item.id, label: item.label, enabled: item.enabled !== false }))
    appendFileSync(path.join(testDir, 'menus.jsonl'), `${JSON.stringify({ at: Date.now(), url: contents.getURL(), items })}\n`)
  }
  const menu = Menu.buildFromTemplate(template.map(item => {
    if (item.type === 'separator') return item
    const { id, label, enabled, role } = item
    return role ? { id, label, enabled, role } : { id, label, enabled, click: () => runMenuItem(item, contents, params, context) }
  }))
  openMenu = menu
  menu.popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined, callback: () => { if (openMenu === menu) openMenu = null } })
}

/** Follows a navigation the window doesn't make itself (policy.mjs): a download with its session, or the browser. */
function follow(contents, verdict, url) {
  if (verdict === 'download') contents.downloadURL(url)
  else if (verdict === 'external') void shell.openExternal(url)
}

/**
 * Chromium's dispositions for links opened with Ctrl/Cmd or the middle button: a new window, as
 * the person asked; a page that opens one itself (target=_blank, window.open) goes to a window
 * that shows that page, if there is one.
 */
const BY_HAND = new Set(['background-tab', 'foreground-tab'])

/** What a page of the window may do. */
function wire(contents, context) {
  const { server, actions, log } = context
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
  // New windows are the app's own (windows.mjs), never the page's children.
  contents.setWindowOpenHandler(({ url, disposition }) => {
    const at = server()
    const verdict = at ? popup(at, url) : opensExternally(url) ? 'external' : 'deny'
    if (verdict === 'allow') actions.open(pagePath(at, url), BY_HAND.has(disposition) ? 'new' : 'window')
    else follow(contents, verdict, url)
    return { action: 'deny' }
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
      shortcut[1](contents, actions)
    })
  }
  contents.on('context-menu', (_, params) => showContextMenu(contents, params, context))
  // A page that won't be left (unsaved changes): a new deployment waits, and a person is asked, as a
  // browser asks. Electron asks nobody by itself: it just stays, as if nothing was clicked.
  contents.on('did-stop-loading', () => updating.delete(contents))
  contents.on('will-prevent-unload', event => {
    const blocked = updating.get(contents)
    updating.delete(contents)
    if (blocked) return void blocked()
    const words = wordsFor(languages.get(contents) ?? app.getLocale())
    const win = BrowserWindow.fromWebContents(contents)
    const options = {
      type: 'question', buttons: [words.leave, words.stay], defaultId: 1, cancelId: 1, noLink: true,
      message: words.leaveTitle, detail: words.leaveDetail,
    }
    const choice = win?.isVisible() ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)
    // preventDefault here means: leave anyway.
    if (choice === 0) event.preventDefault()
  })
}

/**
 * The spellchecker's languages on Windows and Linux: the system's that it has (macOS uses its own
 * spellchecker, with the system's languages).
 */
export function useSystemSpelling() {
  if (platform === 'macos') return
  const have = new Set(session.defaultSession.availableSpellCheckerLanguages)
  const wanted = app.getPreferredSystemLanguages().flatMap(tag => [tag, tag.split('-')[0]]).filter(tag => have.has(tag))
  const languages = [...new Set(wanted)].slice(0, 3)
  session.defaultSession.setSpellCheckerLanguages(languages.length > 0 ? languages : ['en-US'])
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

/** The page each window is loading, until its address is that page's. */
const loading = new WeakMap()

/** The server page `win` shows, or is loading, with its query and hash. */
function shownPage(win, server) {
  return pagePath(server, win.webContents.getURL()) ?? (win.webContents.isLoading() ? (loading.get(win) ?? null) : null)
}

/** Shows `win` at `target` (a path of the server), loading it unless it's there already. */
export function present(win, server, target, { reload: fresh = false } = {}) {
  const at = shownPage(win, server)
  const wanted = typeof target === 'string' && target.startsWith('/') ? target : null
  const stale = !at || fresh || (wanted && wanted !== at)
  const page = wanted ?? at ?? '/'
  if (stale) loading.set(win, page)
  show(win, stale ? () => win.loadURL(serverUrl(server, page)) : null)
}

/** Shows `win` at one of its own pages (PAGES), with `query`. */
export function presentPage(win, file, query = {}) {
  show(win, () => win.loadFile(file, { query }))
}

/** The server page `win` shows, is loading, or means to (the offline page's), with its query and hash; null on Connect. */
export function pageOf(win, server) {
  if (!server || win.isDestroyed()) return null
  const address = win.webContents.getURL()
  if (isOwnPageFile(address, PAGES.offline)) return pagePath(server, new URL(address).searchParams.get('url') ?? '')
  return shownPage(win, server)
}

/** Closes the context menu a test run opened (FOLIO_SHELL_TEST), choosing its item `id` first when given. */
export function closeTestMenu(id = null) {
  const menu = openMenu
  openMenu = null
  menu?.closePopup()
  const item = id ? menu?.getMenuItemById(id) : null
  if (!item) return !id
  item.click()
  return true
}
