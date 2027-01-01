// The macOS menu bar's menus while the window shows: the app menu (Settings…, Hide, Quit, which
// quits the whole app through the native part), Edit (for the usual copy and paste keys), View,
// History, Window (Cmd+W hides the window) and Help.
import { BrowserWindow, Menu } from 'electron'
import { browsing } from './window.mjs'

const focused = () => BrowserWindow.getFocusedWindow()?.webContents ?? null
const on = action => () => {
  const contents = focused()
  if (contents) action(contents)
}

/** The menus, in `words` (words.mjs). `open(path)` shows a page of the server; `quit()` quits the app. */
export function appMenu({ words, open, quit }) {
  return Menu.buildFromTemplate([
    {
      label: 'Folio',
      submenu: [
        { role: 'about', label: words.about },
        { type: 'separator' },
        { label: words.settings, accelerator: 'Command+,', click: () => open('/settings/desktop') },
        { type: 'separator' },
        { role: 'services', label: words.services },
        { type: 'separator' },
        { role: 'hide', label: words.hide },
        { role: 'hideOthers', label: words.hideOthers },
        { role: 'unhide', label: words.showAll },
        { type: 'separator' },
        { label: words.quit, accelerator: 'Command+Q', click: quit },
      ],
    },
    {
      label: words.edit,
      submenu: [
        { role: 'undo', label: words.undo },
        { role: 'redo', label: words.redo },
        { type: 'separator' },
        { role: 'cut', label: words.cut },
        { role: 'copy', label: words.copy },
        { role: 'paste', label: words.paste },
        { role: 'pasteAndMatchStyle', label: words.pasteAndMatchStyle },
        { role: 'delete', label: words.delete },
        { role: 'selectAll', label: words.selectAll },
      ],
    },
    {
      label: words.view,
      submenu: [
        { label: words.reload, accelerator: 'Command+R', click: on(c => browsing.reload(c, false)) },
        { label: words.forceReload, accelerator: 'Command+Shift+R', click: on(c => browsing.reload(c, true)) },
        { label: words.devTools, accelerator: 'Alt+Command+I', click: on(c => c.toggleDevTools()) },
        { type: 'separator' },
        { label: words.actualSize, accelerator: 'Command+0', click: on(c => browsing.zoom(c, 0)) },
        { label: words.zoomIn, accelerator: 'Command+=', click: on(c => browsing.zoom(c, 0.5)) },
        { label: words.zoomOut, accelerator: 'Command+-', click: on(c => browsing.zoom(c, -0.5)) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: words.fullScreen },
      ],
    },
    {
      label: words.history,
      submenu: [
        { label: words.back, accelerator: 'Command+[', click: on(browsing.back) },
        { label: words.forward, accelerator: 'Command+]', click: on(browsing.forward) },
      ],
    },
    {
      role: 'window',
      label: words.window,
      submenu: [
        { role: 'minimize', label: words.minimize },
        { role: 'zoom', label: words.zoom },
        { role: 'close', label: words.close },
        { type: 'separator' },
        { role: 'front', label: words.front },
      ],
    },
    {
      role: 'help',
      label: words.help,
      submenu: [{ label: words.folioHelp, click: () => open('/help') }],
    },
  ])
}
