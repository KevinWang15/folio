import assert from 'node:assert/strict'
import { test } from 'node:test'
import { menuFor, quote } from '../src/contextmenu.mjs'
import { serverOf } from '../src/policy.mjs'
import { wordsFor } from '../src/words.mjs'

const server = serverOf('https://example.com/folio')
const context = (patch = {}) => ({
  server, words: wordsFor('en'), history: { canGoBack: true, canGoForward: false }, ownPage: false, platform: 'windows', dev: false, ...patch,
})
const params = (patch = {}) => ({ pageURL: 'https://example.com/folio/docs/1', linkURL: '', selectionText: '', isEditable: false, mediaType: 'none', srcURL: '', editFlags: {}, ...patch })
const ids = menu => menu.map(item => item.type === 'separator' ? '|' : item.id)

test('elsewhere on a page: Back, Forward, Reload, Copy Page Link, Open Page in Browser', () => {
  const menu = menuFor(params(), context())
  assert.deepEqual(ids(menu), ['back', 'forward', 'reload', '|', 'copy-page-link', 'open-page-browser'])
  assert.equal(menu.find(i => i.id === 'forward').enabled, false)
  assert.equal(menu.find(i => i.id === 'copy-page-link').text, 'https://example.com/folio/docs/1')
  // The window's own pages (Connect, offline) have no page link to give.
  assert.deepEqual(ids(menuFor(params({ pageURL: 'file:///connect.html' }), context({ ownPage: true }))), ['back', 'forward', 'reload'])
  assert.deepEqual(ids(menuFor(params(), context({ dev: true }))).slice(-2), ['|', 'inspect'], 'dev builds only')
})

test('editable fields: undo and redo, the clipboard with plain-text paste, and spelling', () => {
  const editing = params({ isEditable: true, editFlags: { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true } })
  const menu = menuFor(editing, context())
  assert.deepEqual(ids(menu), ['undo', 'redo', '|', 'cut', 'copy', 'paste', 'paste-plain', 'select-all'])
  assert.deepEqual(menu.filter(i => i.enabled === false).map(i => i.id), ['undo', 'redo', 'cut', 'copy'])
  assert.equal(menu.find(i => i.id === 'paste-plain').role, 'pasteAndMatchStyle')
  const misspelled = menuFor({ ...editing, misspelledWord: 'recieve', dictionarySuggestions: ['receive', 'relieve'] }, context())
  assert.deepEqual(ids(misspelled).slice(0, 4), ['suggestion:0', 'suggestion:1', 'add-to-dictionary', '|'])
  assert.equal(misspelled[0].word, 'receive')
  assert.equal(misspelled[2].word, 'recieve')
  assert.deepEqual(ids(menuFor({ ...editing, misspelledWord: 'qzxv', dictionarySuggestions: [] }, context())).slice(0, 2), ['no-suggestions', 'add-to-dictionary'])
})

test('selected text: Copy, Search Folio for it, and Look Up on macOS', () => {
  const selected = params({ selectionText: '  quarterly   planning\nnotes for the whole team ' })
  const menu = menuFor(selected, context())
  assert.deepEqual(ids(menu), ['copy', 'search-folio'])
  assert.equal(menu[1].label, 'Search Folio for “quarterly planning notes…”')
  assert.equal(menu[1].query, 'quarterly planning notes for the whole team')
  // The search box takes 200 characters: a longer selection is only copied.
  assert.deepEqual(ids(menuFor(params({ selectionText: 'x'.repeat(201) }), context())), ['copy'])
  assert.deepEqual(ids(menuFor(params({ selectionText: ` ${'x'.repeat(200)} ` }), context())), ['copy', 'search-folio'])
  assert.deepEqual(ids(menuFor(selected, context({ platform: 'macos' }))), ['copy', 'search-folio', 'look-up'])
  assert.equal(quote('short'), 'short')
  assert.equal(quote('季度计划会议纪要和下一步的行动项以及负责人名单还有截止日期'), '季度计划会议纪要和下一步的行动项以及负责人名单还有截止…')
})

test('links: Folio pages open here or in a new window, others in the browser, mail gives its address', () => {
  const page = menuFor(params({ linkURL: 'https://example.com/folio/docs/2' }), context())
  assert.deepEqual(ids(page), ['open-link', 'open-link-new-window', 'copy-link'])
  assert.equal(page[2].text, 'https://example.com/folio/docs/2')
  assert.deepEqual(ids(menuFor(params({ linkURL: 'https://github.com/x' }), context())), ['open-link-browser', 'copy-link'])
  assert.deepEqual(ids(menuFor(params({ linkURL: 'https://example.com/grafana/' }), context())), ['open-link-browser', 'copy-link'], 'other apps on the host are the browser\'s')
  assert.deepEqual(ids(menuFor(params({ linkURL: 'https://example.com/folio/api/attachments/1' }), context())), ['download-link', 'copy-link'])
  const mail = menuFor(params({ linkURL: 'mailto:ada%40folio.local?subject=Hi' }), context())
  assert.deepEqual(ids(mail), ['copy-address'])
  assert.equal(mail[0].text, 'ada@folio.local')
  assert.deepEqual(ids(menuFor(params({ linkURL: 'javascript:void(0)' }), context())), ['back', 'forward', 'reload', '|', 'copy-page-link', 'open-page-browser'])
})

test('images: Copy Image, Save Image As…, Copy Image Address; a linked image has both', () => {
  const image = params({ mediaType: 'image', srcURL: 'https://example.com/folio/api/attachments/3' })
  assert.deepEqual(ids(menuFor(image, context())), ['copy-image', 'save-image', 'copy-image-address'])
  assert.deepEqual(ids(menuFor({ ...image, srcURL: 'data:image/png;base64,AA' }, context())), ['copy-image', 'save-image'])
  assert.deepEqual(ids(menuFor({ ...image, linkURL: 'https://example.com/folio/docs/2' }, context())),
    ['open-link', 'open-link-new-window', 'copy-link', '|', 'copy-image', 'save-image', 'copy-image-address'])
})

test('the menus speak the page\'s language', () => {
  const zh = menuFor(params({ linkURL: 'https://example.com/folio/docs/2' }), context({ words: wordsFor('zh-CN') }))
  assert.equal(zh[1].label, '在新窗口中打开')
  const ja = menuFor(params({ selectionText: '議事録' }), context({ words: wordsFor('ja') }))
  assert.equal(ja[1].label, '「議事録」を Folio で検索')
})
