import assert from 'node:assert/strict'
import test from 'node:test'
import { ROLES_PATH, BINDINGS_PATH } from '#shared/access.ts'
import { AI_CONVERSATIONS_PATH, AI_KEYS_PATH, aiConversationPath } from '#shared/ai.ts'
import { permission } from '#shared/capabilities.ts'
import { CHANGE_PASSWORD_PATH, IMPERSONATION_PATH, PASSWORD_SESSION_PATH, type Session } from '#shared/session.ts'
import { TOKENS_PATH } from '#shared/tokens.ts'
import { bindSystemRole } from '../backend/access/roles.ts'
import { createPasswordRateLimiter, hashPassword, verifyPassword } from '../backend/auth/password.ts'
import { createTestHarness, extractSessionCookie, json, TEST_PASSWORD } from './helpers.ts'

test('passwords are scrypt hashes and repeated failures are throttled per user', async () => {
  const hash = await hashPassword('CorrectHorseBatteryStaple1!')
  assert.match(hash, /^\$scrypt\$/)
  assert.equal(await verifyPassword('CorrectHorseBatteryStaple1!', hash), true)
  assert.equal(await verifyPassword('wrong-password', hash), false)

  const limiter = createPasswordRateLimiter({ maxUserFailures: 3, windowMs: 60_000 })
  assert.doesNotThrow(() => limiter.check('127.0.0.1', 'u1'))
  for (let i = 0; i < 3; i++) limiter.recordFailure('127.0.0.1', 'u1')
  assert.throws(() => limiter.check('127.0.0.1', 'u1'))
  limiter.recordSuccess('u1')
  assert.doesNotThrow(() => limiter.check('127.0.0.2', 'u1'))
})

test('password sign-in returns the session and its abilities, and a wrong password is refused', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  await harness.user('admin', { admin: true })
  const signIn = (password: string) => app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username: 'admin', password } })
  assert.equal((await signIn('WrongPassword!')).statusCode, 401)
  const response = await signIn(TEST_PASSWORD)
  const session = json<Session>(response)
  assert.ok(extractSessionCookie(response.headers))
  assert.equal(session.user?.username, 'admin')
  assert.ok(session.abilities.global.includes('user.impersonate'))
})

test('changing a password needs the current one', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { cookie } = await harness.user('alice')
  const change = (currentPassword: string) => harness.folio.app.inject({
    method: 'POST', url: CHANGE_PASSWORD_PATH, headers: { cookie }, payload: { currentPassword, newPassword: 'NewPassword456!' },
  })
  assert.equal((await change('WrongPassword!')).statusCode, 401)
  assert.equal((await change(TEST_PASSWORD)).statusCode, 200)
  await harness.signIn('alice', 'NewPassword456!')
})

test('an administrator can act as someone and stop, and acts with that person\'s abilities', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const bob = await harness.user('bob')
  const acting = json<Session>(await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: admin.cookie }, payload: { userId: bob.id } }))
  assert.equal(acting.user?.id, bob.id)
  assert.equal(acting.impersonator?.id, admin.id)
  assert.equal(acting.abilities.global.includes('user.write'), false)
  const restored = json<Session>(await app.inject({ method: 'DELETE', url: IMPERSONATION_PATH, headers: { cookie: admin.cookie } }))
  assert.equal(restored.user?.id, admin.id)
  assert.equal(restored.impersonator, undefined)
  const refused = await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: bob.cookie }, payload: { userId: admin.id } })
  assert.equal(refused.statusCode, 403)
})

test('a delegated user.impersonate grant cannot act as an administrator', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const admin = await harness.user('admin', { admin: true })
  const helper = await harness.user('helper')
  const globalAdmin = await harness.user('alice')
  await bindSystemRole(db, { type: 'user', id: globalAdmin.id }, 'GlobalAdmin', { kind: 'global' })
  const role = json<{ id: string }>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: admin.cookie },
    payload: { name: 'Impersonators', permissions: [permission('user.read'), permission('user.impersonate')] },
  }), 201)
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: admin.cookie },
    payload: { subject: { type: 'user', id: helper.id }, roleId: role.id, scope: { kind: 'global' } },
  }), 201)
  for (const target of [admin, globalAdmin]) {
    const response = await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: helper.cookie }, payload: { userId: target.id } })
    assert.equal(response.statusCode, 403)
  }
})

test('while acting as someone, an administrator cannot reach their tokens, AI key or conversations', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const bob = await harness.user('bob')
  const asBob = { cookie: bob.cookie }
  json(await app.inject({ method: 'POST', url: TOKENS_PATH, headers: asBob, payload: { name: 'Bob CLI', permissions: { docs: 'read' } } }), 201)
  json(await app.inject({
    method: 'PUT', url: AI_KEYS_PATH, headers: asBob,
    payload: { providerId: 'compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-bob-secret', model: 'gpt-4o-mini' },
  }))
  const conversation = aiConversationPath('conv-bob-private')
  const saved = await app.inject({
    method: 'PUT', url: conversation, headers: asBob, payload: { title: 'Private', draft: '', messages: [], headId: null, updatedAt: Date.now() },
  })
  assert.equal(saved.statusCode, 204)

  const headers = { cookie: admin.cookie }
  json(await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers, payload: { userId: bob.id } }))
  for (const [method, url] of [['GET', TOKENS_PATH], ['GET', AI_KEYS_PATH], ['GET', AI_CONVERSATIONS_PATH], ['DELETE', conversation]] as const) {
    assert.equal((await app.inject({ method, url, headers })).statusCode, 403, `${method} ${url}`)
  }
  const minted = await app.inject({ method: 'POST', url: TOKENS_PATH, headers, payload: { name: 'Backdoor', permissions: { docs: 'write' } } })
  assert.equal(minted.statusCode, 403)
})
