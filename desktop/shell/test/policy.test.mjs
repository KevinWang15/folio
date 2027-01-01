import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endsSignIn, isPage, kindOf, navigation, opensExternally, pagePath, popup, serverAddress, serverOf, serverUrl, startsSignIn } from '../src/policy.mjs'

const root = serverOf('https://folio.example.com')
const based = serverOf('https://example.com/folio/')

test('a server is its origin and base path, without a trailing slash', () => {
  assert.deepEqual(root, { origin: 'https://folio.example.com', base: '' })
  assert.deepEqual(based, { origin: 'https://example.com', base: '/folio' })
  assert.deepEqual(serverOf('http://localhost:3000/a/b//'), { origin: 'http://localhost:3000', base: '/a/b' })
  assert.equal(serverAddress(based), 'https://example.com/folio')
  assert.equal(serverAddress(root), 'https://folio.example.com')
})

test('the server’s pages are its origin, under its base path, at Folio’s page paths', () => {
  for (const page of ['https://folio.example.com/docs/1?comment=2#x', 'https://folio.example.com/', 'https://folio.example.com', 'https://folio.example.com/?x=1', 'https://folio.example.com/s/abc/1', 'https://folio.example.com/p/abc', 'https://folio.example.com/settings/desktop']) {
    assert.ok(isPage(root, page), page)
  }
  for (const page of ['https://example.com/folio/spaces/1', 'https://example.com/folio', 'https://example.com/folio/']) assert.ok(isPage(based, page), page)
  assert.ok(!isPage(root, 'https://folio.example.com.evil.org/'))
  assert.ok(!isPage(root, 'http://folio.example.com/'))
  assert.ok(!isPage(root, 'not a url'))
  assert.ok(!isPage(based, 'https://example.com/folio-other/docs/1'))
  assert.ok(!isPage(based, 'https://example.com/docs/1'))
})

test('Folio’s files are the server’s but not pages; other apps on the host aren’t Folio’s', () => {
  assert.equal(kindOf(root, 'https://folio.example.com/api/attachments/1?download=1'), 'file')
  assert.equal(kindOf(based, 'https://example.com/folio/help/index.md'), 'file')
  assert.equal(kindOf(based, 'https://example.com/folio/llms.txt'), 'file')
  assert.equal(kindOf(root, 'https://folio.example.com/help/plugins/hooks#order'), 'page')
  assert.equal(kindOf(root, 'https://folio.example.com/grafana/'), null)
  assert.equal(kindOf(based, 'https://example.com/folio/grafana/'), null)
  assert.equal(kindOf(root, 'https://folio.example.com//evil.org'), null)
  assert.equal(kindOf(root, 'blob:https://folio.example.com/0b1c'), null)
})

test('paths become the server’s addresses, and back', () => {
  assert.equal(serverUrl(root, '/docs/1'), 'https://folio.example.com/docs/1')
  assert.equal(serverUrl(based, '/x?y=1'), 'https://example.com/folio/x?y=1')
  assert.equal(serverUrl(based), 'https://example.com/folio/')
  assert.equal(serverUrl(root, '//evil.org'), 'https://folio.example.com/')
  assert.equal(serverUrl(root, 'https://evil.org'), 'https://folio.example.com/')
  assert.equal(pagePath(based, 'https://example.com/folio/docs/1?y=1#z'), '/docs/1?y=1#z')
  assert.equal(pagePath(based, 'https://example.com/folio'), '/')
  assert.equal(pagePath(based, 'https://example.com/folio?x=1'), '/?x=1')
  assert.equal(pagePath(root, 'https://folio.example.com/api/session'), null)
  assert.equal(pagePath(root, 'https://folio.example.com/grafana/'), null)
  assert.equal(pagePath(root, 'https://other.org/'), null)
})

test('the window stays on the server’s pages, downloads its files, and leaves it only during a sign-in', () => {
  assert.equal(navigation(root, 'https://folio.example.com/login'), 'allow')
  assert.equal(navigation(root, 'https://folio.example.com/oauth/login'), 'allow')
  assert.equal(navigation(based, 'https://example.com/folio/settings/desktop'), 'allow')
  assert.equal(navigation(root, 'https://folio.example.com/api/attachments/1?download=1'), 'download')
  assert.equal(navigation(based, 'https://example.com/folio/help/files/plugin.zip'), 'download')
  assert.equal(navigation(based, 'https://example.com/settings'), 'external')
  assert.equal(navigation(root, 'https://github.com/x'), 'external')
  assert.equal(navigation(root, 'https://folio.example.com/grafana/'), 'external')
  assert.equal(navigation(root, 'mailto:a@b.c'), 'external')
  assert.equal(navigation(root, 'file:///C:/Windows'), 'deny')
  assert.equal(navigation(root, 'javascript:alert(1)'), 'deny')
  assert.equal(navigation(root, 'search-ms:query=x'), 'deny')
  // At the identity provider, while signing in: its own pages and the way back.
  assert.equal(navigation(root, 'https://id.example.org/authorize', { signingIn: true }), 'allow')
  assert.equal(navigation(root, 'https://folio.example.com/oauth/callback?code=1', { signingIn: true }), 'allow')
  assert.equal(navigation(root, 'mailto:a@b.c', { signingIn: true }), 'external')
  assert.equal(navigation(root, 'folio://open/', { signingIn: true }), 'deny')
})

test('a sign-in starts at the server’s /oauth/login and ends back on its pages', () => {
  assert.ok(startsSignIn(root, 'https://folio.example.com/oauth/login?returnTo=%2F'))
  assert.ok(startsSignIn(based, 'https://example.com/folio/oauth/login'))
  assert.ok(!startsSignIn(based, 'https://example.com/oauth/login'))
  assert.ok(!startsSignIn(root, 'https://folio.example.com/oauth/loginx'))
  assert.ok(!startsSignIn(root, 'https://folio.example.com/login'))
  assert.ok(!startsSignIn(root, 'https://id.example.org/oauth/login'))
  assert.ok(!endsSignIn(root, 'https://folio.example.com/oauth/callback?code=1'))
  assert.ok(endsSignIn(root, 'https://folio.example.com/'))
  assert.ok(endsSignIn(based, 'https://example.com/folio/docs/1'))
  assert.ok(!endsSignIn(root, 'https://id.example.org/authorize'))
})

test('new windows: the server’s pages in the app, its files downloaded, web pages in the browser, nothing blank', () => {
  assert.equal(popup(root, 'https://folio.example.com/docs/1'), 'allow')
  assert.equal(popup(root, 'https://folio.example.com/api/attachments/1'), 'download')
  assert.equal(popup(root, 'https://gitlab.example.org/'), 'external')
  assert.equal(popup(root, 'https://folio.example.com/grafana/'), 'external')
  assert.equal(popup(root, 'about:blank'), 'deny')
  assert.equal(popup(root, 'blob:https://folio.example.com/0b1c'), 'deny')
  assert.equal(popup(root, 'ms-officecmd:x'), 'deny')
  assert.ok(opensExternally('https://x.org') && opensExternally('mailto:a@b.c') && !opensExternally('search-ms:x'))
})
