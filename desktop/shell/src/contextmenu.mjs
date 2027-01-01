// The window's context menu: what right-clicking a page shows when the page doesn't show its own
// (Folio's menus call preventDefault, and then Electron shows none). Pure: `menuFor` answers a
// template of plain items ({ id, label, enabled?, role?, checked? } or { type: 'separator' }), and
// window.mjs attaches what each id does. test/contextmenu.test.mjs checks every kind.
import { kindOf, opensExternally } from './policy.mjs'

/** Longest selection a menu item quotes ("Search Folio for “…”"). */
const QUOTE_MAX = 28
/** The longest query the search box takes (the native part's search.open). */
export const SEARCH_MAX = 200

/** `text` on one line and cut to at most QUOTE_MAX characters, with an ellipsis when cut. */
export function quote(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (line.length <= QUOTE_MAX) return line
  const cut = line.slice(0, QUOTE_MAX - 1)
  // At a word's end, when there is one in the second half; Chinese and Japanese have none.
  const space = cut.lastIndexOf(' ')
  return `${(space > QUOTE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * The menu for Electron's context-menu `params` on a page: spelling suggestions, editing, the
 * selection, a link, an image, and, with nothing of those, the page itself. `server` is the server
 * the window shows (null on Connect); `words` the page's language's (words.mjs); `history`
 * { canGoBack, canGoForward }; `ownPage` whether the page is the window's own (Connect, offline);
 * `platform` 'windows' or 'macos'; `dev` adds Inspect.
 */
export function menuFor(params, { server, words, history, ownPage, platform, dev }) {
  const groups = []
  const link = params.linkURL || ''
  const selection = quote(params.selectionText)
  const image = params.mediaType === 'image' && params.srcURL

  if (params.isEditable && params.misspelledWord) {
    const suggestions = (params.dictionarySuggestions ?? []).slice(0, 5)
    groups.push([
      ...(suggestions.length > 0
        ? suggestions.map((word, i) => ({ id: `suggestion:${i}`, label: word, word }))
        : [{ id: 'no-suggestions', label: words.noSuggestions, enabled: false }]),
      { id: 'add-to-dictionary', label: words.addToDictionary, word: params.misspelledWord },
    ])
  }

  if (params.isEditable) {
    const can = params.editFlags ?? {}
    groups.push([
      { id: 'undo', role: 'undo', label: words.undo, enabled: can.canUndo !== false },
      { id: 'redo', role: 'redo', label: words.redo, enabled: can.canRedo !== false },
    ])
    groups.push([
      { id: 'cut', role: 'cut', label: words.cut, enabled: can.canCut !== false },
      { id: 'copy', role: 'copy', label: words.copy, enabled: can.canCopy !== false },
      { id: 'paste', role: 'paste', label: words.paste, enabled: can.canPaste !== false },
      { id: 'paste-plain', role: 'pasteAndMatchStyle', label: words.pastePlain, enabled: can.canPaste !== false },
      { id: 'select-all', role: 'selectAll', label: words.selectAll, enabled: can.canSelectAll !== false },
    ])
  } else if (selection) {
    // The selection on one line, as the search box takes it: offered only when it fits there.
    const query = String(params.selectionText).replace(/\s+/g, ' ').trim()
    groups.push([
      { id: 'copy', role: 'copy', label: words.copy },
      ...(query.length <= SEARCH_MAX ? [{ id: 'search-folio', label: words.searchFolioFor.replace('{text}', selection), query }] : []),
      ...(platform === 'macos' ? [{ id: 'look-up', label: words.lookUp.replace('{text}', selection) }] : []),
    ])
  }

  if (link) {
    if (/^mailto:/i.test(link)) {
      groups.push([{ id: 'copy-address', label: words.copyAddress, text: decodeURIComponent(link.replace(/^mailto:/i, '').split('?')[0]) }])
    } else {
      const kind = server ? kindOf(server, link) : null
      if (kind === 'page') {
        groups.push([
          { id: 'open-link', label: words.open, url: link },
          { id: 'open-link-new-window', label: words.openInNewWindow, url: link },
          { id: 'copy-link', label: words.copyLink, text: link },
        ])
      } else if (kind === 'file') {
        groups.push([
          { id: 'download-link', label: words.download, url: link },
          { id: 'copy-link', label: words.copyLink, text: link },
        ])
      } else if (opensExternally(link)) {
        groups.push([
          { id: 'open-link-browser', label: words.openInBrowser, url: link },
          { id: 'copy-link', label: words.copyLink, text: link },
        ])
      }
    }
  }

  if (image) {
    groups.push([
      { id: 'copy-image', label: words.copyImage },
      { id: 'save-image', label: words.saveImageAs, url: params.srcURL },
      ...(/^https?:/.test(params.srcURL) ? [{ id: 'copy-image-address', label: words.copyImageAddress, text: params.srcURL }] : []),
    ])
  }

  if (groups.length === 0) {
    groups.push([
      { id: 'back', label: words.back, enabled: history.canGoBack },
      { id: 'forward', label: words.forward, enabled: history.canGoForward },
      { id: 'reload', label: words.reload },
    ])
    if (!ownPage && server && params.pageURL) {
      groups.push([
        { id: 'copy-page-link', label: words.copyPageLink, text: params.pageURL },
        { id: 'open-page-browser', label: words.openPageInBrowser, url: params.pageURL },
      ])
    }
  }

  if (dev) groups.push([{ id: 'inspect', label: words.inspect }])
  return groups.flatMap((group, i) => (i === 0 ? group : [{ type: 'separator' }, ...group]))
}
