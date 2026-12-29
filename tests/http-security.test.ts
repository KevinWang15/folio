import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import test from 'node:test'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SETTINGS_PATH } from '#shared/settings.ts'
import { clientAddress, isAllowedOrigin, proxyTrust, rawRequestOrigin } from '../backend/origin.ts'
import { createTestHarness, json, TEST_PASSWORD } from './helpers.ts'

test('every response carries the security headers, a request id and the commit', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const ready = await harness.folio.app.inject({ url: '/api/health/ready' })
  assert.equal(json<{ status: string }>(ready).status, 'ready')
  assert.equal(ready.headers['x-content-type-options'], 'nosniff')
  assert.equal(ready.headers['referrer-policy'], 'strict-origin-when-cross-origin')
  assert.match(String(ready.headers['content-security-policy']), /frame-ancestors 'self'/)
  assert.ok(ready.headers['x-request-id'])
  assert.ok(ready.headers['x-app-commit'])
})

test('cookie requests from another site are refused, including sign-in', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('alice')
  const update = (headers: Record<string, string>) =>
    app.inject({ method: 'PATCH', url: SETTINGS_PATH, headers: { cookie, ...headers }, payload: { theme: 'dark' } })
  assert.equal(json<{ code: string }>(await update({ origin: 'https://evil.example' }), 403).code, 'badOrigin')
  assert.equal(json<{ code: string }>(await update({ 'sec-fetch-site': 'cross-site' }), 403).code, 'badOrigin')
  assert.equal((await update({ origin: 'http://127.0.0.1:3000' })).statusCode, 200)
  const signIn = await app.inject({
    method: 'POST', url: PASSWORD_SESSION_PATH, headers: { origin: 'https://evil.example' }, payload: { username: 'alice', password: TEST_PASSWORD },
  })
  assert.equal(signIn.statusCode, 403)
})

test('a malformed JSON body is invalid input', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const response = await harness.folio.app.inject({
    method: 'POST', url: PASSWORD_SESSION_PATH, headers: { 'content-type': 'application/json' }, payload: '{not valid json',
  })
  assert.equal(json<{ code: string }>(response, 400).code, 'invalidInput')
})

test('raw requests honor APP_ORIGINS and trust X-Forwarded-* only from the configured proxies', () => {
  const request = (remoteAddress: string, headers: Record<string, string>) =>
    ({ socket: { remoteAddress, encrypted: false }, headers }) as unknown as IncomingMessage
  const forwarded = { host: 'wiki.example', 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https' }
  const cidr = proxyTrust('10.0.0.0/8')
  assert.equal(clientAddress(request('203.0.113.5', forwarded), cidr), '203.0.113.5')
  assert.equal(clientAddress(request('10.1.2.3', forwarded), cidr), '198.51.100.7')
  assert.equal(rawRequestOrigin(request('203.0.113.5', forwarded), cidr), 'http://wiki.example')
  assert.equal(rawRequestOrigin(request('10.1.2.3', forwarded), cidr), 'https://wiki.example')
  assert.equal(clientAddress(request('203.0.113.5', forwarded), proxyTrust(false)), '203.0.113.5')

  const origins = { siteOrigin: 'https://wiki.example', allowedOrigins: ['https://desk.example'] }
  assert.ok(isAllowedOrigin('https://desk.example', undefined, origins))
  assert.ok(isAllowedOrigin('https://wiki.example/page?q=1', undefined, origins))
  assert.ok(isAllowedOrigin('http://127.0.0.1:3000', 'http://127.0.0.1:3000', origins))
  assert.equal(isAllowedOrigin('https://evil.example', 'http://wiki.example', origins), false)
  assert.equal(isAllowedOrigin('not a url', undefined, origins), false)
})
