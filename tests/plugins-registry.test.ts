import assert from 'node:assert/strict'
import test from 'node:test'
import { frontendServer } from './frontend.ts'

// Exercises the plugin hook chain the way installed plugins use it, without a browser.
test('plugin hooks: order, replacement, ownership and failures', async t => {
  const vite = await frontendServer(t)
  const registry = await vite.ssrLoadModule('/frontend/plugins/registry.ts')
  const ctx = (id: string) => ({ plugin: { id, version: '1.0.0' } })
  const entry = (id: string, order: number) => ({
    id, order, enabled: true, status: 'active', manifest: { id, name: id, version: '1.0.0', pluginApiVersion: 1 },
    hookFiles: [], hasBootHooks: false, sizeBytes: 0, warnings: [], registeredHooks: [],
  })
  const register = (id: string, order: number, name: string, handler: unknown, replaces = false) =>
    registry.registerPluginHook(id, order, name, handler, ctx(id), replaces)
  const warningsOf = async (id: string) => {
    await new Promise(resolve => setTimeout(resolve, 0))
    return registry.getPluginHostSnapshot().entries.find((e: { id: string }) => e.id === id)?.warnings ?? []
  }
  const reset = (...ids: string[]) => {
    registry.resetPluginRegistryForTest()
    registry.setPluginHostMeta({ entries: ids.map((id, i) => entry(id, i)) })
  }

  await t.test('plugins higher on /plugins run outermost; replacements run innermost', () => {
    reset('top', 'bottom', 'replacer')
    register('bottom', 1, 'ask.systemPrompt', (s: string, next: (s: string) => string) => next(s) + ' bottom')
    register('top', 0, 'ask.systemPrompt', (s: string, next: (s: string) => string) => next(s) + ' top')
    assert.equal(registry.runHook('ask.systemPrompt', 'stock', (s: string) => s), 'stock bottom top')
    register('replacer', 2, 'ask.systemPrompt', () => 'replaced', true)
    assert.equal(registry.runHook('ask.systemPrompt', 'stock', (s: string) => s), 'replaced bottom top')
  })

  await t.test('skipping next() without declaring replaces is a warning', async () => {
    reset('rude')
    register('rude', 0, 'ask.systemPrompt', () => 'mine')
    assert.equal(registry.runHook('ask.systemPrompt', 'stock', (s: string) => s), 'mine')
    assert.match((await warningsOf('rude'))[0], /without calling next\(\)/)
  })

  await t.test('a throwing plugin is skipped and marked failed', () => {
    reset('broken', 'fine')
    register('broken', 0, 'ask.systemPrompt', () => { throw new Error('boom') })
    register('fine', 1, 'ask.systemPrompt', (s: string, next: (s: string) => string) => next(s) + '!')
    assert.equal(registry.runHook('ask.systemPrompt', 'stock', (s: string) => s), 'stock!')
    assert.equal(registry.getPluginError('broken'), 'boom')
    let calls = 0
    register('broken', 0, 'notices.toast', (input: unknown, next: (i: unknown) => void) => { calls++; next(input) })
    registry.runHook('notices.toast', { message: 'hi' }, () => undefined)
    assert.equal(calls, 0, 'hooks of a failed plugin stop running')
  })

  await t.test('a plugin that throws after next() keeps the rest of the chain\'s value', () => {
    reset('late')
    register('late', 0, 'ask.systemPrompt', (s: string, next: (s: string) => string) => { next(s); throw new Error('late') })
    assert.equal(registry.runHook('ask.systemPrompt', 'stock', (s: string) => s), 'stock')
  })

  await t.test('list hooks can change stock entries in place', () => {
    reset('home')
    const stockHome = { path: '/', element: 'HOME' }
    const stock = [stockHome, { path: '/plugins', element: 'PLUGINS' }]
    register('home', 0, 'router.routes', (input: { items: typeof stock }, next: (i: unknown) => typeof stock) =>
      next(input).map(route => route.path === '/' ? { ...route, element: 'PLUGIN HOME' } : route))
    const routes = registry.runListHook('router.routes', { items: stock })
    assert.equal(routes.length, 2)
    assert.notEqual(routes[0], stockHome, 'the plugin\'s route replaces the stock one')
    assert.equal(routes[1], stock[1], 'untouched stock entries stay the same objects')
  })

  await t.test('duplicate keys: stock first, then the plugin highest on /plugins', async () => {
    reset('a', 'b')
    const stock = [{ id: 'home', label: 'Home' }]
    register('b', 1, 'shell.sidebarItems', (input: { items: object[] }, next: (i: unknown) => object[]) =>
      [...next(input), { id: 'home', label: 'B home' }, { id: 'x', label: 'B x' }])
    register('a', 0, 'shell.sidebarItems', (input: { items: object[] }, next: (i: unknown) => object[]) =>
      [...next(input), { id: 'x', label: 'A x' }])
    const items = registry.runListHook('shell.sidebarItems', { items: stock })
    assert.deepEqual(items.map((i: { label: string }) => i.label), ['Home', 'A x'])
    assert.match((await warningsOf('b')).join('\n'), /already has an entry with id "home"/)
    assert.match((await warningsOf('b')).join('\n'), /already has an entry with id "x"/)
    assert.deepEqual(await warningsOf('a'), [])
  })

  await t.test('the /plugins route can never be changed', async () => {
    reset('hijack')
    const stock = [{ path: '/plugins', element: 'PLUGINS' }]
    register('hijack', 0, 'router.routes', (input: { items: typeof stock }, next: (i: unknown) => typeof stock) =>
      next(input).map(route => ({ ...route, element: 'EVIL' })))
    assert.equal(registry.runListHook('router.routes', { items: stock })[0], stock[0])
    assert.match((await warningsOf('hijack'))[0], /can't be changed/)
  })

  await t.test('list hooks pass context and prepended entries belong to the plugin', () => {
    reset('panels')
    let seen: unknown
    register('panels', 0, 'doc.sidebarPanels', (input: { items: object[]; document: unknown }, next: (i: unknown) => object[]) => {
      seen = input.document
      return next({ ...input, items: [{ id: 'stats', title: 'Stats', icon: 'list', render: () => 'S' }, ...input.items] })
    })
    const document = { documentId: 'd1' }
    const panels = registry.runListHook('doc.sidebarPanels', { items: [], document })
    assert.equal(seen, document)
    assert.equal(panels.length, 1)
    assert.notEqual(typeof panels[0].render(), 'string', 'plugin render output is wrapped in its error boundary')
  })

  await t.test('a list hook that returns a non-array fails just that plugin', () => {
    reset('bad')
    register('bad', 0, 'shell.sidebarItems', () => 'nope')
    const stock = [{ id: 'home' }]
    assert.deepEqual(registry.runListHook('shell.sidebarItems', { items: stock }), stock)
    assert.match(registry.getPluginError('bad'), /must return an array/)
  })

  await t.test('editor actions that throw mark their plugin failed instead of throwing', () => {
    reset('action')
    register('action', 0, 'editor.toolbarActions', (input: { items: object[] }, next: (i: unknown) => object[]) =>
      [...next(input), { id: 'boom', label: 'Boom', run: () => { throw new Error('run failed') } }])
    const [action] = registry.runListHook('editor.toolbarActions', { items: [], document: {} })
    assert.doesNotThrow(() => action.run({}))
    assert.equal(registry.getPluginError('action'), 'run failed')
  })

  await t.test('async hooks follow the same order and failure rules', async () => {
    reset('one', 'two')
    register('one', 0, 'search.results', async (input: { results: string[] }, next: (i: unknown) => Promise<string[]>) => [...await next(input), 'one'])
    register('two', 1, 'search.results', async () => { throw new Error('two failed') })
    const results = await registry.runAsyncHook('search.results', { query: 'q', results: ['stock'] }, (i: { results: string[] }) => i.results)
    assert.deepEqual(results, ['stock', 'one'])
    assert.equal(registry.getPluginError('two'), 'two failed')
  })

  await t.test('errors from further down the chain pass through without blaming the plugin', async () => {
    reset('logger')
    register('logger', 0, 'request.intercept', async (request: unknown, next: (r: unknown) => Promise<unknown>) => await next(request))
    const aborted = new Error('aborted')
    await assert.rejects(registry.runAsyncHook('request.intercept', { path: '/x', init: {} }, async () => { throw aborted }), aborted)
    assert.equal(registry.getPluginError('logger'), undefined)
    register('logger', 0, 'ask.systemPrompt', (s: string, next: (s: string) => string) => next(s))
    assert.throws(() => registry.runHook('ask.systemPrompt', 'x', () => { throw aborted }), aborted)
    assert.equal(registry.getPluginError('logger'), undefined)
  })

  registry.resetPluginRegistryForTest()
})
