import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidates, find, isFolioSession } from '../src/connect.mjs'
import { serverAddress } from '../src/policy.mjs'

const FOLIO_SESSION = { user: null, abilities: { global: [], organization: [] }, oidcEnabled: false, signupEnabled: false, searchTypes: [] }

test('what a person types names servers, the most specific base path first', () => {
  const names = input => candidates(input).map(serverAddress)
  assert.deepEqual(names('folio.example.com'), ['https://folio.example.com'])
  assert.deepEqual(names('  https://folio.example.com/  '), ['https://folio.example.com'])
  assert.deepEqual(names('http://localhost:3000'), ['http://localhost:3000'])
  assert.deepEqual(names('example.com/folio/docs/1b2c?comment=3#x'), [
    'https://example.com/folio/docs/1b2c',
    'https://example.com/folio/docs',
    'https://example.com/folio',
    'https://example.com',
  ])
  // Folio's base paths are letters, digits, _ and -: a file's name isn't one.
  assert.deepEqual(names('https://example.com/folio/llms.txt'), ['https://example.com/folio', 'https://example.com'])
  assert.deepEqual(names(''), [])
  assert.deepEqual(names('ftp://example.com'), [])
  assert.deepEqual(names('https://user:pw@example.com'), [])
  assert.deepEqual(names('not an address'), [])
})

test('a Folio answers /api/session with its own shape', () => {
  assert.ok(isFolioSession(FOLIO_SESSION))
  assert.ok(isFolioSession({ ...FOLIO_SESSION, user: { id: '1', name: 'Ada', username: 'ada' } }))
  assert.ok(!isFolioSession({ user: null }))
  assert.ok(!isFolioSession(null))
  assert.ok(!isFolioSession('ok'))
})

/** Servers by address: each answers /health and /api/session as given; unknown hosts don't answer. */
function net(routes) {
  const asked = []
  const getJson = async url => {
    asked.push(url)
    const host = new URL(url).host
    if (!Object.keys(routes).some(address => new URL(address).host === host)) throw new Error('net::ERR_NAME_NOT_RESOLVED')
    const answer = routes[url]
    if (answer === undefined) return { url, status: 404, json: null }
    return typeof answer === 'function' ? answer() : { url, status: 200, json: answer }
  }
  return { asked, getJson }
}

test('connecting finds the Folio under its base path, from a page address too', async () => {
  const { asked, getJson } = net({
    'https://example.com/folio/health': { status: 'ok', commit: 'abc' },
    'https://example.com/folio/api/session': FOLIO_SESSION,
  })
  const found = await find('example.com/folio/docs/1', getJson)
  assert.equal(serverAddress(found.server), 'https://example.com/folio')
  assert.deepEqual(asked, [
    'https://example.com/folio/docs/1/health',
    'https://example.com/folio/docs/health',
    'https://example.com/folio/health',
    'https://example.com/folio/api/session',
  ])
})

test('connecting follows the server to where /health really is', async () => {
  const { getJson } = net({
    'http://folio.example.com/health': () => ({ url: 'https://folio.example.com/health', status: 200, json: { status: 'ok' } }),
    'https://folio.example.com/api/session': FOLIO_SESSION,
  })
  assert.equal(serverAddress((await find('http://folio.example.com', getJson)).server), 'https://folio.example.com')
})

test('connecting says why not: no address, nothing answering, or not a Folio', async () => {
  assert.deepEqual(await find('  ', net({}).getJson), { error: 'invalid' })
  assert.deepEqual(await find('nowhere.example', net({}).getJson), { error: 'unreachable', detail: 'net::ERR_NAME_NOT_RESOLVED' })
  const other = net({ 'https://blog.example.com/health': { status: 'ok' }, 'https://blog.example.com/api/session': { user: 'me' } })
  assert.deepEqual(await find('blog.example.com', other.getJson), { error: 'notFolio' })
  const html = net({ 'https://shop.example.com/': 'x' })
  assert.deepEqual(await find('shop.example.com/a/b', html.getJson), { error: 'notFolio' })
  // A gateway in front of nothing, or a proxy that can't get there, answers for the server.
  for (const status of [502, 407]) {
    const proxied = net({ 'https://down.example.com/health': () => ({ url: 'https://down.example.com/health', status, json: null }) })
    assert.deepEqual(await find('down.example.com', proxied.getJson), { error: 'unreachable', detail: `HTTP ${status}` })
  }
})
