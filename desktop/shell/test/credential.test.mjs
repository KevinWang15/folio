import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PERMISSIONS, current, revoke, sync, tokenName } from '../src/credential.mjs'

const NOW = Date.parse('2027-01-01T00:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const user = { name: 'Ada Lovelace', username: 'ada' }

/** Folio's token API, in memory: { calls, tokens, api }. */
function server({ session = { user }, tokens = [], revoked = 204 } = {}) {
  const calls = []
  let n = 0
  const api = async (method, path, body) => {
    calls.push(`${method} ${path}`)
    if (path === '/api/session') return { status: 200, json: session }
    if (method === 'GET' && path === '/api/tokens') return { status: 200, json: { tokens } }
    if (method === 'POST' && path === '/api/tokens') {
      const token = { id: `new-${++n}`, name: body.name, permissions: body.permissions, expiresAt: new Date(NOW + body.expiresInDays * DAY).toISOString() }
      tokens.push(token)
      return { status: 201, json: { token, secret: `flpat_${String(n).padStart(46, '0')}` } }
    }
    if (method === 'DELETE' && path === '/api/session/impersonation') return { status: 200, json: { user } }
    if (method === 'DELETE' && path.startsWith('/api/tokens/')) {
      const at = tokens.findIndex(t => `/api/tokens/${t.id}` === path)
      if (at >= 0) tokens.splice(at, 1)
      return { status: revoked, json: null }
    }
    return { status: 404, json: { code: 'notFound' } }
  }
  return { calls, tokens, api }
}

test('a signed-in window hands the native part a new, read-only token named after the computer', async () => {
  const { calls, api } = server()
  const made = await sync({ api, status: null, platform: 'windows', host: 'DESKTOP-1', now: NOW })
  assert.equal(made.username, 'ada')
  assert.equal(made.tokenId, 'new-1')
  assert.match(made.secret, /^flpat_/)
  assert.equal(Date.parse(made.expiresAt), NOW + 90 * DAY)
  assert.deepEqual(made.permissions, PERMISSIONS)
  assert.deepEqual(calls, ['GET /api/session', 'GET /api/tokens', 'POST /api/tokens'])
  assert.ok(Object.values(PERMISSIONS).every(access => access === 'read'))
})

test('the token reads what the native part shows and Ask AI’s read tools need, and Folio knows each resource', async () => {
  const { TOKEN_RESOURCES } = await import('../../../shared/tokens.ts')
  assert.deepEqual(Object.keys(PERMISSIONS).sort(), ['access', 'comments', 'docs', 'favorites', 'notifications', 'settings', 'spaces', 'versions'])
  for (const resource of Object.keys(PERMISSIONS)) assert.ok(TOKEN_RESOURCES.includes(resource), resource)
})

test('nothing happens while the native part’s token is good, or the window is signed out or acting as someone', async () => {
  const good = { tokenId: 't', username: 'ada', expiresAt: new Date(NOW + 60 * DAY).toISOString(), permissions: PERMISSIONS, valid: true }
  for (const [session, status] of [[{ user }, good], [{ user: null }, null], [{ user, impersonator: { name: 'Admin' } }, null]]) {
    const { calls, api } = server({ session })
    assert.equal(await sync({ api, status, platform: 'macos', host: 'mac', now: NOW }), null)
    assert.deepEqual(calls, ['GET /api/session'])
  }
})

test('a token near its end, refused, someone else’s or with other permissions is replaced under the same name', async () => {
  const name = tokenName('macos', 'Adas-MacBook')
  const status = (patch = {}) => ({ tokenId: 'old', username: 'ada', expiresAt: null, permissions: PERMISSIONS, valid: true, ...patch })
  for (const stale of [
    status({ expiresAt: new Date(NOW + 10 * DAY).toISOString() }),
    status({ valid: false }),
    status({ username: 'someone.else' }),
    status({ permissions: { docs: 'read' } }),
    null,
  ]) {
    const { calls, tokens, api } = server({ tokens: [{ id: 'old', name, permissions: PERMISSIONS }, { id: 'mine', name: 'CLI', permissions: {} }] })
    const made = await sync({ api, status: stale, platform: 'macos', host: 'Adas-MacBook', now: NOW })
    assert.equal(made.tokenId, 'new-1')
    assert.deepEqual(calls.slice(-2), ['DELETE /api/tokens/old', 'POST /api/tokens'])
    assert.deepEqual(tokens.map(t => t.id), ['mine', 'new-1'])
  }
})

test('names say the platform and fit Folio’s 100 characters; a near end is within 30 days', () => {
  assert.equal(tokenName('windows', 'DESKTOP-1'), 'Folio for Windows (DESKTOP-1)')
  assert.equal(tokenName('macos', 'Adas-MacBook'), 'Folio for Mac (Adas-MacBook)')
  assert.equal(tokenName('windows', 'x'.repeat(200)).length, 100)
  assert.equal(tokenName('macos', ''), 'Folio for Mac')
  const at = days => ({ tokenId: 't', username: 'Ada', expiresAt: new Date(NOW + days * DAY).toISOString(), permissions: PERMISSIONS, valid: true })
  assert.ok(current(at(31), 'ada', NOW))
  assert.ok(!current(at(29), 'ada', NOW))
  assert.ok(current({ ...at(1), expiresAt: null }, 'ada', NOW))
})

test('revoking says when there was no session to do it with, and acts as oneself first', async () => {
  const gone = server({ revoked: 404 })
  assert.equal(await revoke({ api: gone.api, tokenId: 'old' }), 'revoked')
  assert.deepEqual(gone.calls, ['GET /api/session', 'DELETE /api/tokens/old'])
  assert.equal(await revoke({ api: server({ session: { user: null } }).api, tokenId: 'old' }), 'signedOut')
  assert.equal(await revoke({ api: server({ revoked: 401 }).api, tokenId: 'old' }), 'signedOut')
  const acting = server({ session: { user, impersonator: { name: 'Admin' } } })
  assert.equal(await revoke({ api: acting.api, tokenId: 'old' }), 'revoked')
  assert.deepEqual(acting.calls, ['GET /api/session', 'DELETE /api/session/impersonation', 'DELETE /api/tokens/old'])
  await assert.rejects(revoke({ api: server({ revoked: 500 }).api, tokenId: 'old' }), /500/)
})
