// Folio's app window: the person's Folio server, loaded live, so it is always what is deployed
// there. The native part (desktop/native: the tray or menu bar, the search box) starts it when it
// is first needed, with what to show, and tells it more over its pipe or socket; closing the
// window hides it. Without a server yet, it shows Connect, its own page, to choose one. While it's
// hidden, a new deployment (the server's /health commit) reloads it, so it opens on the current
// Folio.
//
//   --native-pipe=NAME     the native part's named pipe (Windows) or Unix socket (macOS); without
//                          it the window runs on its own (development)
//   --server=URL           the Folio server, origin and base path, until the native part says which
//                          it keeps (shell.attach); without either, Connect
//   --user-data=DIR        the browser profile (default: see README, "Files")
//   --open=PATH            show this page of the server (with --new-window, in a new window)
//   --sign-in              sign in (or, already signed in, hand the native part its token)
//   --sign-out=TOKEN_ID    revoke that token and sign the session out
//   --connect[=URL]        show Connect, filled in with URL
import { appendFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, net, session, webContents } from 'electron'
import * as aiConnection from './ai.mjs'
import * as connect from './connect.mjs'
import * as credential from './credential.mjs'
import { appMenu } from './menu.mjs'
import { Native } from './native.mjs'
import { isPage, pagePath, serverAddress, serverOf, serverUrl } from './policy.mjs'
import { jsonFile } from './store.mjs'
import { PAGES, applyPage, closeTestMenu, forceTheme, isOwnPageFile, platform, presentPage, serveWindowButtons, setRecording, testDir, useSystemSpelling } from './window.mjs'
import { windows } from './windows.mjs'
import { wordsFor } from './words.mjs'

const APP_ID = 'io.github.kevinwang15.folio'
const HEALTH_EVERY_MS = 5 * 60 * 1000
const SYNC_EVERY_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000

/** `--name=value` (or `--name`, true) from a command line. */
function parseArgs(argv) {
  const args = {}
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(arg)
    if (match) args[match[1]] = match[2] ?? true
  }
  return args
}

/** A server from an address, or null when it isn't one. */
function parseServer(address) {
  if (typeof address !== 'string' || address === '') return null
  try {
    const server = serverOf(address)
    return /^https?:/.test(server.origin) ? server : null
  } catch {
    return null
  }
}

/**
 * The window's profile and logs, where the native part keeps its own: on Windows
 * %LOCALAPPDATA%\Folio\shell with the logs folder beside it; on macOS
 * ~/Library/Application Support/Folio/shell and ~/Library/Logs/Folio. A profile elsewhere (the
 * native part's --profile) has its logs beside it.
 */
function folders(userDataArg) {
  const local = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Folio')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Folio') : path.join(app.getPath('appData'), 'Folio')
  const standard = path.join(local, 'shell')
  const userData = typeof userDataArg === 'string' ? path.resolve(userDataArg) : standard
  const logs = process.platform === 'darwin' && userData === standard ? path.join(os.homedir(), 'Library', 'Logs', 'Folio') : path.join(userData, '..', 'logs')
  return { userData, logs }
}

const args = parseArgs(process.argv.slice(1))
const { userData, logs } = folders(args['user-data'])
/** The Folio server the window shows; null until one is chosen (Connect). */
let server = parseServer(args.server ?? process.env.FOLIO_SERVER)

app.setName('Folio')
app.setPath('userData', userData)
app.setAppLogsPath(logs)
if (platform === 'windows') {
  // The window is clear (window.mjs), and there Chromium's partial redraws got the edge of a part
  // that changed wrong: it redraws the whole window instead.
  app.commandLine.appendSwitch('ui-disable-partial-swap')
}
// The site can tell it's in the app (frontend/desktopApp.ts).
app.userAgentFallback = `${app.userAgentFallback} FolioDesktop/${app.getVersion()} (${platform})`

function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map(p => (p instanceof Error ? p.message : String(p))).join(' ')}\n`
  try {
    mkdirSync(logs, { recursive: true })
    appendFileSync(path.join(logs, 'shell.log'), line)
  } catch {
    // No log folder: the console only.
  }
  console.log(line.trimEnd())
}

// One window process per profile: a second launch hands its command line to the first
// ('second-instance') and ends.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

const words = wordsFor(app.getPreferredSystemLanguages?.()[0] ?? app.getLocale())
const native = new Native()
/** The windows to reopen (their pages, bounds and whether maximized) and the pages' theme. */
const windowStore = jsonFile(path.join(userData, 'window.json'))
/** Tokens a sign-out couldn't revoke (no session left to do it with), and on which server: revoked once signed in there again. */
const revocations = jsonFile(path.join(userData, 'revoke.json'))
/** The app's windows (windows.mjs), once it's ready. */
let wins = null
let quitting = false
/** The server's commit each window's page came from. */
const commits = new WeakMap()

/** The server's API with the window's session (its cookie): { status, json }. */
async function api(method, apiPath, body) {
  if (!server) throw new Error('no server chosen')
  const response = await session.defaultSession.fetch(serverUrl(server, apiPath), {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  let json = null
  try {
    json = await response.json()
  } catch {
    // 204, or not JSON.
  }
  return { status: response.status, json }
}

/** A JSON answer from anywhere, without the window's session, for Connect: { url, status, json }. */
async function getJson(url) {
  const response = await net.fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  let json = null
  if (response.ok) {
    try {
      json = await response.json()
    } catch {
      // Not JSON: not a Folio.
    }
  }
  return { url: response.url || url, status: response.status, json }
}

// --- The native part's token and AI connection ----------------------------------------------------
// The native part is the one keeper of both (credential.status says what it has, never the
// secret). Every operation on them runs in one queue, so a sign-out never meets a sync halfway.

const tokenStatus = () => (native.connected ? native.call('credential.status').catch(() => null) : Promise.resolve(null))

let queue = Promise.resolve()
/** Runs `operation` after those before it: its promise, which the queue goes on after either way. */
const serially = operation => {
  const result = queue.then(operation)
  queue = result.catch(error => log('the desktop token and AI connection:', error))
  return result
}

/** The tokens waiting to be revoked on the current server. */
function waitingRevocations() {
  const kept = revocations.read()
  return server && kept.server === serverAddress(server) ? (kept.tokens ?? []) : []
}

/** Revokes these tokens; any the window can't (signed out) waits for the next sign-in. */
async function revokeAll(tokenIds) {
  const left = new Set(waitingRevocations())
  for (const tokenId of new Set(tokenIds.filter(Boolean))) {
    if ((await credential.revoke({ api, tokenId })) === 'revoked') left.delete(tokenId)
    else left.add(tokenId)
  }
  revocations.write({ server: serverAddress(server), tokens: [...left] })
}

/** The AI connection last handed over, so a page load that changed nothing sends nothing. */
let aiSent

async function syncAiNow() {
  const read = await aiConnection.read({ api })
  if (!read) return
  const sent = JSON.stringify(read.connection)
  if (sent === aiSent) return
  if (read.connection) await native.call('ai.set', read.connection)
  else await native.call('ai.clear')
  aiSent = sent
  log(read.connection ? `handed the app the AI connection (${read.connection.providerId})` : 'the app has no AI connection')
}

const syncAi = () => serially(async () => {
  if (native.connected && server) await syncAiNow()
})

const syncAll = () => serially(async () => {
  if (!native.connected || !server) return
  const waiting = waitingRevocations()
  if (waiting.length > 0) await revokeAll(waiting)
  const made = await credential.sync({ api, status: await tokenStatus(), platform, host: os.hostname().replace(/\.local$/, '') })
  if (made) {
    await native.call('credential.set', made)
    log('handed the app a token for', made.username)
  }
  await syncAiNow()
})

let syncTimer = null
function scheduleSync() {
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => void syncAll(), 1500)
}

/** Forgets what the native part had of this person: their token and their AI connection. */
async function clearNative() {
  if (!native.connected) return
  await native.call('credential.clear')
  await native.call('ai.clear')
  aiSent = JSON.stringify(null)
}

/** Signs this computer out: the token the native part had (and any it has now) goes, then the session. */
const signOut = tokenId => serially(async () => {
  try {
    if (server) {
      await revokeAll([tokenId, (await tokenStatus())?.tokenId])
      await api('DELETE', '/api/session')
    }
  } finally {
    await clearNative().catch(error => log('clearing the app:', error))
    // Every window was the session's: this one signs in again, the others follow.
    const shown = showServer('/login')
    wins.reloadOthers(shown?.webContents)
  }
})

async function signIn() {
  if (!server) return showConnect()
  const answer = await api('GET', '/api/session').catch(() => null)
  if (answer?.json?.user) {
    // Signed in already: the native part only needed its token.
    showServer(null)
    await syncAll()
  } else {
    showServer('/login')
  }
}

// --- The server ------------------------------------------------------------------------------------

/** Shows a page of the server in the window that opens it (windows.mjs: 'route', 'window' or 'new'; `from` the window asking). */
function showServer(target, mode = 'route', from = null) {
  return wins.open(target, mode, from)
}

/** Shows Connect, filled in with `prefill` (or the server's address, to go back to). */
function showConnect(prefill = null) {
  return wins.connect(prefill)
}

/**
 * Leaves the server: signs out there (the token revoked with the session), and the native part
 * forgets the token, the AI connection, the server and the search box's recents.
 */
async function leaveServer() {
  if (server) {
    try {
      await revokeAll([(await tokenStatus())?.tokenId])
      await api('DELETE', '/api/session')
    } catch (error) {
      log('signing out of', serverAddress(server), error)
    }
  }
  await clearNative()
  if (native.connected) await native.call('server.clear')
  revocations.write({ server: null, tokens: [] })
  log('left', server ? serverAddress(server) : 'no server')
  server = null
  // One window stays, for Connect.
  wins.closeAllButOne()
  watchServer()
}

/** Connect's answer: finds the server the address names, has the native part keep it, and opens it. */
async function connectTo(address) {
  const found = await connect.find(address, getJson)
  if (found.error) {
    log('connecting to', JSON.stringify(address), 'failed:', found.error, found.detail ?? '')
    return found
  }
  const chosen = serverAddress(found.server)
  try {
    await serially(async () => {
      if (server && serverAddress(server) === chosen) return
      if (server) await leaveServer()
      const kept = native.connected ? await native.call('server.set', { server: chosen }) : { server: chosen }
      server = serverOf(kept.server)
      watchServer()
      log('connected to', kept.server)
    })
  } catch (error) {
    return { error: 'refused', detail: error.message }
  }
  showServer('/')
  return { server: chosen }
}

/**
 * What the window's pages do on the server that the native part hears of. Signing out there signs
 * this computer out: the token goes first, while the session can, and the native part forgets the
 * token and the AI connection. Signing in with a password (or finishing a sign-up) hands it a token
 * and the AI connection; an OIDC sign-in ends in a full page load, which does (onServerLoaded).
 */
function watchServer() {
  const { webRequest } = session.defaultSession
  if (!server) {
    webRequest.onBeforeRequest(null)
    webRequest.onCompleted(null)
    return
  }
  webRequest.onBeforeRequest({ urls: [serverUrl(server, '/api/session')] }, (details, callback) => {
    if (details.method !== 'DELETE' || details.webContentsId === undefined || !native.connected) return callback({})
    serially(async () => {
      await revokeAll([(await tokenStatus())?.tokenId])
      await clearNative()
    }).catch(() => {}).finally(() => callback({}))
  })
  webRequest.onCompleted({ urls: [serverUrl(server, '/api/session'), serverUrl(server, '/api/session/password'), serverUrl(server, '/api/signup/complete')] }, details => {
    if (details.webContentsId === undefined || details.statusCode !== 200) return
    const from = webContents.fromId(details.webContentsId)
    if (details.method === 'DELETE') {
      // Signed out in one window: the others show sign-in too.
      wins.reloadOthers(from)
    } else if (details.method === 'POST') {
      scheduleSync()
      signedInElsewhere(from)
    }
  })
}

/** Signed in in one window: the others that wait on the sign-in page go where they were going. */
function signedInElsewhere(from) {
  for (const win of wins.all()) {
    if (win.webContents === from) continue
    const at = pagePath(server, win.webContents.getURL())
    if (!at?.startsWith('/login')) continue
    const returnTo = new URLSearchParams(at.split('?')[1] ?? '').get('returnTo')
    void win.loadURL(serverUrl(server, returnTo?.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'))
  }
}

// --- The native part ----------------------------------------------------------------------------

async function attach() {
  try {
    await native.connect(args['native-pipe'])
    const attached = await native.call('shell.attach', { pid: process.pid })
    // The native part keeps the server (config.json): what it has is the windows'.
    if (attached && 'server' in attached && (attached.server || '') !== (server ? serverAddress(server) : '')) {
      server = parseServer(attached.server)
      if (!server && wins) showConnect()
      watchServer()
    }
    aiSent = undefined
    log('attached to the app, on', server ? serverAddress(server) : 'no server yet')
    scheduleSync()
    return true
  } catch (error) {
    log('attaching to the app:', error)
    return false
  }
}

// What arrives before the window exists (a second launch, the native part) waits for it.
let ready = false
const queued = []
const whenStarted = action => (ready ? action() : queued.push(action))

native.on('event', message => whenStarted(() => {
  switch (message.event) {
    case 'open':
      showServer(message.path ?? null, message.newWindow === true ? 'new' : 'route')
      break
    case 'signIn':
      void signIn()
      break
    case 'signOut':
      void signOut(message.tokenId ?? null)
      break
    case 'credential':
      // The native part's token stopped working: a signed-in window makes a new one.
      scheduleSync()
      break
    case 'connect':
      connectLink(message.server ?? null)
      break
    case 'quit':
      quitting = true
      app.quit()
      break
  }
}))

native.on('close', () => {
  if (quitting) return
  log('the app closed its connection; trying again')
  const retry = async () => {
    if (!quitting && !native.connected && !(await attach())) setTimeout(retry, 5000)
  }
  setTimeout(retry, 2000)
})

/** Quits the whole app: the native part ends, and tells the window to (the 'quit' event). */
function quitApp() {
  const alone = () => {
    quitting = true
    app.quit()
  }
  if (!native.connected) return alone()
  native.call('command', { name: 'quit' }).catch(alone)
}

// --- Keeping up with the server -------------------------------------------------------------------

async function health() {
  if (!server) return null
  try {
    const response = await net.fetch(serverUrl(server, '/health'), { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    return response.ok ? ((await response.json())?.commit ?? null) : null
  } catch {
    return null
  }
}

/** A new deployment: each window whose page came from an older one reloads, while it's hidden. */
async function checkForUpdate() {
  if (!server) return
  const commit = await health()
  if (!commit) return
  const older = wins.all().filter(win => {
    // Unknown since the page loaded (/health didn't answer then): this is the page's.
    if (!commits.has(win.webContents)) commits.set(win.webContents, commit)
    return commits.get(win.webContents) !== commit
  })
  if (older.length > 0) wins.markStale(older)
}

// --- Starting ------------------------------------------------------------------------------------

/** A `folio://connect?server=` link: Connect, filled in, unless the window is on that server already. */
function connectLink(address) {
  const linked = parseServer(address)
  if (server && linked && serverAddress(linked) === serverAddress(server)) showServer(null)
  else showConnect(address)
}

/** What a command line asks the window for. */
function run(command) {
  if (command.connect !== undefined) return connectLink(typeof command.connect === 'string' ? command.connect : null)
  if (command['sign-out'] !== undefined) return void signOut(typeof command['sign-out'] === 'string' ? command['sign-out'] : null)
  if (command['sign-in']) return void signIn()
  showServer(typeof command.open === 'string' ? command.open : null, command['new-window'] ? 'new' : 'route')
}

/** Whether a page of the server asks (the preload runs in pages, not in the frames they embed). */
const fromServer = event => server !== null && isPage(server, event.sender.getURL())

app.on('second-instance', (_, argv) => whenStarted(() => run(parseArgs(argv.slice(1)))))

app.on('window-all-closed', () => app.quit())

app.on('before-quit', event => {
  // On macOS the Dock's Quit reaches the window process alone: the whole app quits instead.
  if (platform === 'macos' && !quitting && native.connected) {
    event.preventDefault()
    quitApp()
    return
  }
  quitting = true
  // The windows open now come back at the next start.
  wins?.quit()
})

// The Dock icon (macOS, while a window shows): clicking it brings one up.
app.on('activate', () => whenStarted(() => {
  if (!wins.anyOpen()) showServer(null)
}))

/** Whether one of the window's own pages asks. */
const fromOwnPage = event => isOwnPageFile(event.sender.getURL(), PAGES.connect) || isOwnPageFile(event.sender.getURL(), PAGES.offline)

ipcMain.on('folio:page', (event, page) => {
  if (!fromServer(event) && !fromOwnPage(event)) return
  applyPage(BrowserWindow.fromWebContents(event.sender), page ?? {})
  if (fromServer(event) && (page?.theme === 'light' || page?.theme === 'dark')) wins?.setTheme(page.theme, page.explicit === true)
})
serveWindowButtons(() => server)

// The site's "Open in new window" (folioDesktop.openWindow): a window that shows the page, or a new one.
ipcMain.on('folio:open-window', (event, target) => {
  if (fromServer(event) && typeof target === 'string' && target.startsWith('/') && !target.startsWith('//')) {
    showServer(target, 'window', BrowserWindow.fromWebContents(event.sender))
  }
})

/** What the windows' pages ask of the app (window.mjs). */
const actions = {
  open: (target, mode) => showServer(target, mode),
  newWindow: () => showServer(null, 'new'),
  // "Search Folio for …": the native part's search box, with the text.
  searchFolio: query => {
    if (native.connected) native.call('search.open', { query }).catch(error => log('opening the search box:', error))
  },
}

ipcMain.on('folio:ai-changed', event => {
  if (fromServer(event)) void syncAi()
})

ipcMain.on('folio:notifications-changed', event => {
  if (fromServer(event) && native.connected) native.call('notifications.changed').catch(() => {})
})

ipcMain.handle('folio:connect', async (event, { address } = {}) => {
  if (!isOwnPageFile(event.sender.getURL(), PAGES.connect)) return { error: 'refused' }
  try {
    return await connectTo(String(address ?? ''))
  } catch (error) {
    log('connecting:', error)
    return { error: 'unreachable', detail: error.message }
  }
})

/** Pages recording a shortcut, and what ends it when the page leaves or goes. */
const recordingEnds = new Map()

/**
 * While Settings records a shortcut, the window lets its keys through (window.mjs), and the native
 * part lets go of its own (settings.recording); a page that leaves or goes meanwhile ends it.
 */
function record(page, on) {
  const end = recordingEnds.get(page)
  if (end) {
    recordingEnds.delete(page)
    page.off('did-navigate', end)
    page.off('destroyed', end)
  }
  setRecording(page, on)
  if (!on) return
  const stop = () => {
    record(page, false)
    if (native.connected) native.call('settings.recording', { on: false }).catch(() => {})
  }
  recordingEnds.set(page, stop)
  page.once('did-navigate', stop)
  page.once('destroyed', stop)
}

// The app's settings, for Settings → Desktop app (preload.cjs): the native part has them
// (settings.*), but for Change server, which the window does.
const SETTINGS_METHODS = new Set(['get', 'set', 'recording', 'changeServer'])
ipcMain.handle('folio:settings', async (event, { method, params } = {}) => {
  const page = event.sender
  // The offline page may change the server too: the one it can't reach may be gone for good.
  const allowed = fromServer(event) || (method === 'changeServer' && isOwnPageFile(page.getURL(), PAGES.offline))
  if (!SETTINGS_METHODS.has(method) || !allowed) return { error: 'refused' }
  if (method === 'changeServer') {
    // Connect starts from the old address, to edit or to connect to again.
    const left = server ? serverAddress(server) : null
    try {
      await serially(leaveServer)
      return { settings: null }
    } catch (error) {
      return { error: error.message }
    } finally {
      showConnect(left)
    }
  }
  if (method === 'recording') record(page, params?.on === true)
  if (!native.connected) return { error: 'unavailable' }
  try {
    return { settings: await native.call(`settings.${method}`, method === 'recording' ? { on: params?.on === true } : (params ?? null)) }
  } catch (error) {
    return { error: error.message }
  }
})

// A test run's controls (FOLIO_SHELL_TEST; preload.cjs lends them to its pages as
// window.folioDesktopTest): input as a person gives it, the windows as the app sees them, and
// captures of them.
if (testDir) {
  const press = (contents, key, modifiers = []) => {
    for (const type of ['keyDown', 'char', 'keyUp']) contents.sendInputEvent({ type, keyCode: key, modifiers })
  }
  ipcMain.handle('folio:test', async (event, { action, id, x, y, width, height, maximized, focused, page, query, theme, button = 'left', modifiers = [], key } = {}) => {
    const target = typeof id === 'number' ? BrowserWindow.fromId(id) : BrowserWindow.fromWebContents(event.sender)
    switch (action) {
      case 'click':
        for (const type of ['mouseDown', 'mouseUp']) target.webContents.sendInputEvent({ type, x, y, button, modifiers, clickCount: 1 })
        return true
      case 'key':
        press(target.webContents, key, modifiers)
        return true
      case 'closeMenu':
        return closeTestMenu(id ?? null)
      case 'windows':
        return wins.all().map(win => ({
          id: win.id, url: win.webContents.getURL(), title: win.getTitle(), visible: win.isVisible(), focused: win.isFocused(),
          bounds: win.getBounds(), maximized: win.isMaximized(),
        }))
      case 'focus':
        target.focus()
        return true
      case 'state':
        // What the page is told of its window, for design captures (a display without a window manager
        // maximizes and focuses nothing).
        target.webContents.send('folio:window-state', { maximized: maximized === true, focused: focused !== false })
        return true
      case 'close':
        target.close()
        return true
      case 'resize':
        target.setBounds({ x, y, width, height })
        return true
      case 'page':
        // One of the window's own pages (PAGES), as the window shows it: Connect, offline.
        presentPage(target, PAGES[page], query ?? {})
        return true
      case 'theme':
        forceTheme(theme)
        return true
      case 'capture':
        return (await target.webContents.capturePage()).toPNG().toString('base64')
      case 'quit':
        quitApp()
        return true
    }
    return false
  })
}

app.whenReady().then(async () => {
  if (!primary) return
  if (platform === 'windows') app.setAppUserModelId(APP_ID)
  if (platform === 'macos') {
    app.dock?.hide()
    Menu.setApplicationMenu(appMenu({ words, open: target => showServer(target), newWindow: actions.newWindow, quit: quitApp }))
  }
  const ses = session.defaultSession
  useSystemSpelling()

  // While the window shows the server, its pages (and the frames they embed, as far as their
  // `allow` lets them) may use what a browser would let them. Other schemes are the navigation
  // policy's (policy.mjs): only a page's own mail link goes to another app from here.
  const onSite = contents => server !== null && isPage(server, contents?.getURL() ?? '')
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission === 'openExternal') return callback(onSite(contents) && details.isMainFrame && /^mailto:/i.test(details.externalURL ?? ''))
    callback(onSite(contents))
  })
  ses.setPermissionCheckHandler((contents, permission) => permission !== 'openExternal' && onSite(contents))
  watchServer()

  wins = windows({
    server: () => server,
    store: windowStore,
    log,
    actions,
    // The native part brings the last window back; on its own (no native part), closing it ends the app.
    keepLast: () => !quitting && native.connected,
    onServerLoaded: win => {
      const loaded = win.webContents
      void health().then(commit => {
        if (commit && !loaded.isDestroyed()) commits.set(loaded, commit)
      })
      scheduleSync()
    },
  })

  if (typeof args['native-pipe'] === 'string') await attach()
  // The windows from last time, then what this start asks for, in them.
  wins.restore()
  ready = true
  run(args)
  for (const action of queued.splice(0)) action()
  setInterval(() => void checkForUpdate(), HEALTH_EVERY_MS)
  // The token's renewal, for a window that stays open for days.
  setInterval(scheduleSync, SYNC_EVERY_MS)
}).catch(error => {
  log('starting:', error)
  app.quit()
})
