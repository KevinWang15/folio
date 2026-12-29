import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Link, MemoryRouter, useLocation } from 'react-router'
import { frontendServer } from './frontend.ts'

// Folio's frame and page views, through Folio's own modules.
test('framed pages share one frame route, and page views keep navigation to themselves', async t => {
  const vite = await frontendServer(t)
  const { routeTree, isSignedInPage, AppRoutesContext } = await vite.ssrLoadModule('/frontend/workspace/appRoutes.tsx')
  const { viewNavigator } = await vite.ssrLoadModule('/frontend/workspace/viewNavigator.ts')
  const { PageView } = await vite.ssrLoadModule('/frontend/workspace/PageView.tsx')
  const { RequireAuth } = await vite.ssrLoadModule('/frontend/session/RequireAuth.tsx')

  const routes = [
    { path: '/login', element: h('p', null, 'login'), frame: false },
    { path: '/help/*', element: h('p', null, 'help') },
    { path: '/', element: h('p', null, 'home'), signedIn: true },
    { path: '/docs/:id', element: h('p', null, 'doc'), signedIn: true },
  ]

  await t.test('every framed page is a child of the one frame route, so the frame stays mounted', () => {
    const frame = h('div', null, 'frame')
    const tree = routeTree(routes, frame)
    assert.deepEqual(tree.map((route: { path?: string }) => route.path), ['/login', undefined, '*'])
    const framed = tree[1]
    assert.equal(framed.element, frame)
    assert.deepEqual(framed.children.map((route: { path: string }) => route.path), ['/help/*', '/', '/docs/:id'])
    // Pages for signed-in people go through RequireAuth; the rest render as they are.
    assert.equal(framed.children[2].element.type, RequireAuth)
    assert.equal(framed.children[0].element, routes[1].element)
  })

  await t.test('only framed pages for signed-in people count as signed-in pages', () => {
    assert.equal(isSignedInPage(routes, '/'), true)
    assert.equal(isSignedInPage(routes, '/docs/abc'), true)
    assert.equal(isSignedInPage(routes, '/help/plugins'), false)
    assert.equal(isSignedInPage(routes, '/login'), false)
    assert.equal(isSignedInPage(routes, '/nowhere'), false)
  })

  await t.test('a view\'s links and redirects go to its host; addresses and history are the app\'s', () => {
    const appCalls: unknown[] = []
    const app = {
      createHref: (to: { pathname: string }) => `/base${to.pathname}`,
      go: (delta: number) => appCalls.push(['go', delta]),
      push: (to: unknown) => appCalls.push(['push', to]),
      replace: (to: unknown) => appCalls.push(['replace', to]),
    }
    const calls: unknown[] = []
    const navigator = viewNavigator(app, (to: unknown, options: unknown) => calls.push([to, options]))
    navigator.push({ pathname: '/docs/1', search: '?mode=edit' })
    navigator.replace('/settings/profile#token')
    assert.deepEqual(calls, [
      [{ pathname: '/docs/1', search: '?mode=edit', hash: '' }, { replace: false }],
      [{ pathname: '/settings/profile', search: '', hash: '#token' }, { replace: true }],
    ])
    navigator.go(-1)
    assert.deepEqual(appCalls, [['go', -1]], 'only going back reaches the app')
    assert.equal(navigator.createHref({ pathname: '/docs/2' }), '/base/docs/2')
  })

  await t.test('a view draws the page at its own location, whatever the app\'s address', () => {
    function Probe() {
      return h('p', null, `at ${useLocation().pathname}`, h(Link, { to: '/docs/2' }, 'next'))
    }
    const viewRoutes = [{ path: '/docs/:id', element: h(Probe) }]
    const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/settings'] },
      h(AppRoutesContext, { value: viewRoutes },
        h(PageView, { location: { pathname: '/docs/1', search: '', hash: '' }, onNavigate: () => {} }))))
    assert.match(html, /class="fl-page-view"/)
    assert.match(html, /at \/docs\/1/)
    assert.match(html, /href="\/docs\/2"/)
  })
})
