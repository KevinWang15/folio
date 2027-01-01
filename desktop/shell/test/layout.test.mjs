import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CASCADE, cascade, onScreen, pageOnly, pickWindow, restore } from '../src/layout.mjs'

const w = (id, path, usedAt, visible = true) => ({ id, path, usedAt, visible })

test('opening a page focuses a window that shows it, else uses the last window, else makes one', () => {
  const windows = [w(1, '/docs/a?comment=1', 10), w(2, '/spaces/s', 30), w(3, '/', 20)]
  assert.deepEqual(pickWindow(windows, '/docs/a#x'), { action: 'focus', id: 1 }, 'the same page, whatever its query and hash')
  assert.deepEqual(pickWindow(windows, '/docs/b'), { action: 'navigate', id: 2 }, 'the window used last')
  assert.deepEqual(pickWindow(windows, null), { action: 'focus', id: 2 }, 'no page: only shows the last window')
  assert.deepEqual(pickWindow([], '/docs/b'), { action: 'create' })
  assert.deepEqual(pickWindow([], null), { action: 'create' })
})

test('the hidden window (the last one, closed) stands in for a new one', () => {
  const hidden = [w(9, '/docs/a', 50, false)]
  assert.deepEqual(pickWindow(hidden, '/docs/a'), { action: 'navigate', id: 9 })
  assert.deepEqual(pickWindow(hidden, '/docs/b'), { action: 'navigate', id: 9 })
  assert.deepEqual(pickWindow(hidden, null), { action: 'navigate', id: 9 })
  assert.deepEqual(pickWindow(hidden, '/docs/b', 'new'), { action: 'navigate', id: 9 })
  assert.deepEqual(pickWindow([w(1, '/', 1), ...hidden], '/x', 'new'), { action: 'navigate', id: 9 })
})

test('New Window always makes one; the site\'s "Open in new window" focuses a window that shows the page first', () => {
  const windows = [w(1, '/docs/a', 10), w(2, '/', 30)]
  assert.deepEqual(pickWindow(windows, '/docs/a', 'new'), { action: 'create' })
  assert.deepEqual(pickWindow(windows, null, 'new'), { action: 'create' })
  assert.deepEqual(pickWindow(windows, '/docs/a', 'window'), { action: 'focus', id: 1 })
  assert.deepEqual(pickWindow(windows, '/docs/b', 'window'), { action: 'create' })
  // From the page's own window: a second window on it.
  assert.deepEqual(pickWindow(windows, '/docs/a', 'window', 1), { action: 'create' })
  assert.deepEqual(pickWindow([...windows, w(3, '/docs/a', 5)], '/docs/a', 'window', 1), { action: 'focus', id: 3 })
})

test('pages compare by path alone', () => {
  assert.equal(pageOnly('/docs/a?x=1#y'), '/docs/a')
  assert.equal(pageOnly('?x=1'), '/')
  assert.equal(pageOnly(null), null)
})

const screen = { x: 0, y: 0, width: 1920, height: 1040 }

test('new windows cascade 24 px from the last one, and start again at the top left at the screen\'s edge', () => {
  assert.deepEqual(cascade({ x: 100, y: 80, width: 1200, height: 800 }, screen), { x: 100 + CASCADE, y: 80 + CASCADE, width: 1200, height: 800 })
  assert.deepEqual(cascade({ x: 700, y: 200, width: 1200, height: 800 }, screen), { x: CASCADE, y: CASCADE, width: 1200, height: 800 })
  assert.deepEqual(cascade(null, screen), { x: 320, y: 90, width: 1280, height: 860 })
  assert.deepEqual(cascade({ x: 0, y: 0, width: 3000, height: 2000 }, screen).width, 1920, 'never larger than the screen')
})

test('windows come back on their server, where they were, and at least one does', () => {
  const session = {
    server: 'https://folio.example.com',
    windows: [
      { path: '/docs/a', bounds: { x: 10, y: 10, width: 1000, height: 700 }, maximized: false },
      { path: '/spaces/s?x=1', bounds: { x: 5000, y: 10, width: 900, height: 600 }, maximized: true },
      { path: '//evil.org', bounds: null },
    ],
  }
  assert.deepEqual(restore(session, 'https://folio.example.com', [screen]), [
    { path: '/docs/a', bounds: { x: 10, y: 10, width: 1000, height: 700 }, maximized: false },
    { path: '/spaces/s?x=1', bounds: { width: 900, height: 600 }, maximized: true },
    { path: '/', bounds: null, maximized: false },
  ])
  assert.deepEqual(restore(session, 'https://other.example.com', [screen]), [{ path: '/', bounds: null, maximized: false }])
  assert.deepEqual(restore(undefined, 'https://folio.example.com', [screen]), [{ path: '/', bounds: null, maximized: false }])
  assert.ok(onScreen({ x: 100, y: 100, width: 800, height: 600 }, [screen]) && !onScreen({ x: -2000, y: 0, width: 800, height: 600 }, [screen]))
})
