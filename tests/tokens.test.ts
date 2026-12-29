import assert from 'node:assert/strict'
import test from 'node:test'
import { GROUPS_PATH, USERS_PATH } from '#shared/access.ts'
import { DOCS_PATH } from '#shared/documents.ts'
import { SESSION_PATH, type Session } from '#shared/session.ts'
import { SETTINGS_PATH } from '#shared/settings.ts'
import { TOKENS_PATH, tokenPath, tokenRegeneratePath, type CreatedTokenResponse } from '#shared/tokens.ts'
import { hashToken, isWellFormed, newSecret } from '../backend/tokens/secret.ts'
import { createTestHarness, json } from './helpers.ts'

test('token secrets start with flpat_ and carry a checksum', () => {
  const secret = newSecret()
  assert.match(secret, /^flpat_/)
  assert.equal(isWellFormed(secret), true)
  assert.equal(hashToken(secret).byteLength, 32)
  const tampered = secret.slice(0, -1) + (secret.endsWith('0') ? '1' : '0')
  assert.equal(isWellFormed(tampered), false)
})

test('a token acts only within its permissions until it is revoked', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  assert.equal((await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: admin.cookie }, payload: { name: 'Empty', permissions: {} },
  })).statusCode, 400)
  const { secret, token } = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: admin.cookie },
    payload: { name: 'Read Only Docs', permissions: { docs: 'read', spaces: 'read' }, expiresInDays: 30 },
  }), 201)
  assert.match(secret, /^flpat_/)
  const headers = { authorization: `Bearer ${secret}` }
  assert.equal(json<Session>(await app.inject({ url: SESSION_PATH, headers })).permissions?.docs, 'read')
  assert.equal((await app.inject({ url: DOCS_PATH + '?view=recent', headers })).statusCode, 200)
  assert.equal((await app.inject({ url: DOCS_PATH + '?view=recent&counts=home', headers })).statusCode, 403, 'Home counts include favorites, which need their own permission')
  assert.equal((await app.inject({ method: 'POST', url: GROUPS_PATH, headers, payload: { name: 'Blocked Group' } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'DELETE', url: tokenPath(token.id), headers: { cookie: admin.cookie } })).statusCode, 204)
  assert.equal((await app.inject({ url: USERS_PATH, headers })).statusCode, 401)
})

test('editing a token changes its permissions, and regenerating it replaces the secret', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('alice')
  const created = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie },
    payload: { name: 'Automation', description: 'CI sync', permissions: { settings: 'read', docs: 'read' } },
  }), 201)
  const settings = (secret: string, method: 'GET' | 'PATCH') => app.inject({
    method, url: SETTINGS_PATH, headers: { authorization: `Bearer ${secret}` }, ...(method === 'PATCH' && { payload: { theme: 'light' } }),
  })
  assert.equal((await settings(created.secret, 'GET')).statusCode, 200)
  assert.equal((await settings(created.secret, 'PATCH')).statusCode, 403)
  json(await app.inject({
    method: 'PATCH', url: tokenPath(created.token.id), headers: { cookie },
    payload: { name: 'Automation v2', description: 'Updated', permissions: { settings: 'write', docs: 'read' } },
  }))
  const regenerated = json<CreatedTokenResponse>(await app.inject({ method: 'POST', url: tokenRegeneratePath(created.token.id), headers: { cookie } }))
  assert.notEqual(regenerated.secret, created.secret)
  assert.equal((await settings(created.secret, 'GET')).statusCode, 401)
  assert.equal((await settings(regenerated.secret, 'PATCH')).statusCode, 200)
})
