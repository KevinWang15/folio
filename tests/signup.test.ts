import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { PEOPLE_PATH, USERS_PATH } from '#shared/access.ts'
import { DOCS_PATH } from '#shared/documents.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import {
  PASSWORD_SESSION_PATH, SESSION_PATH, SIGNUP_REQUEST_PATH, SIGNUP_VERIFY_PATH, SIGNUP_COMPLETE_PATH, SIGNUP_USERNAME_PATTERN, type Session,
} from '#shared/session.ts'
import { SPACES_PATH, spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { signupMessage } from '../backend/auth/signup.ts'
import { readMail } from '../backend/config.ts'
import type { MailMessage } from '../backend/mail.ts'
import { createTestHarness, eventually, extractSessionCookie, json, TEST_PASSWORD } from './helpers.ts'

function tokenOf(mail: MailMessage) {
  const match = mail.text.match(/\/signup#([a-zA-Z0-9_-]{43})/)
  assert.ok(match)
  return match[1]
}

const account = { username: 'new_user', name: 'New User', password: 'A good test password' }

test('the username pattern supports both browser form and API validation', () => {
  for (const flag of ['u', 'v']) {
    const pattern = new RegExp(SIGNUP_USERNAME_PATTERN, flag)
    assert.match('folio-editor.1', pattern)
    assert.doesNotMatch('person@example.com', pattern)
  }
})

test('public sign-up is opt-in and mail configuration fails closed', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  assert.equal(json<Session>(await app.inject(SESSION_PATH)).signupEnabled, false)
  assert.equal((await app.inject({ url: SIGNUP_REQUEST_PATH, method: 'POST', payload: {} })).statusCode, 404)
  const site = 'https://folio.example'
  const env = { FOLIO_SIGNUP_ENABLED: 'true', FOLIO_EMAIL_FROM: 'folio@example.com', FOLIO_EMAIL: 'smtp', FOLIO_SMTP_HOST: 'localhost' }
  assert.equal(readMail(site, {}).mailer, undefined)
  assert.throws(() => readMail(site, { ...env, FOLIO_SMTP_USERNAME: 'sender' }), /credentials/)
  assert.throws(() => readMail(site, { ...env, NODE_ENV: 'production', FOLIO_SMTP_SECURITY: 'none' }), /TLS/)
  assert.throws(() => readMail(site, { ...env, FOLIO_EMAIL: 'engagelab' }), /EngageLab/)
  assert.throws(() => readMail('http://folio.example', { ...env, NODE_ENV: 'production' }), /HTTPS/)
  assert.ok(readMail(site, env).mailer)
})

test('EngageLab sends Folio text and HTML to one recipient using the hosted mail contract', async t => {
  const site = 'https://folio.example/wiki'
  const send = readMail(site, {
    FOLIO_SIGNUP_ENABLED: 'true', FOLIO_EMAIL_FROM: 'folio@example.com', FOLIO_EMAIL: 'engagelab',
    ENGAGE_LAB_USERNAME: 'mock', ENGAGE_LAB_API_KEY: 'mock-key',
  }).mailer!
  const mail = signupMessage('test@example.com', site, 'test-token')
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://email.api.engagelab.cc/v1/mail/send')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Basic ' + Buffer.from('mock:mock-key').toString('base64'))
    assert.deepEqual(JSON.parse(String(init.body)), {
      from: 'folio@example.com', to: [mail.to], body: { subject: mail.subject, content: { text: mail.text, html: mail.html } },
    })
    return new Response(null, { status: 202 })
  })
  await send(mail)
  mock.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  await assert.rejects(send(mail), /rejected/)
})

test('verified registration is atomic, private, case-insensitive and separate from staff provisioning', async t => {
  const messages: MailMessage[] = []
  const harness = await createTestHarness({
    site: 'https://folio.example/wiki', basePath: '/wiki',
    mailer: async message => { messages.push(message) },
    signupEnabled: true,
  })
  t.after(() => harness.close())
  const { db, folio: { accounts, app, registeredRoutes } } = harness
  const post = (path: string, payload: object, headers = {}) => app.inject({ method: 'POST', url: '/wiki' + path, payload, headers })
  assert.deepEqual(registeredRoutes.filter(r => r.url.startsWith('/api/signup')).map(r => r.policy.kind), ['public', 'public', 'public'])
  const staff = await harness.user('staff', { email: 'staff@example.org' })
  const { rows: [company] } = await db.query(
    "INSERT INTO spaces(slug,name,kind,org_node_id,created_by) VALUES ('staff','Staff handbook','wiki',org_root(),$1) RETURNING id", [staff.id],
  )
  const { rows: [other] } = await db.query("SELECT id FROM spaces WHERE kind='personal' AND owner_id=$1", [staff.id])
  const request = { email: ' Private@Example.org ', locale: 'ja' }
  assert.equal((await post(SIGNUP_REQUEST_PATH, { ...request, locale: 'xx' })).statusCode, 400)
  assert.equal((await post(SIGNUP_REQUEST_PATH, request, { origin: 'https://elsewhere.example' })).statusCode, 403)
  assert.equal((await post(SIGNUP_REQUEST_PATH, { email: 'a@b\r\nbcc:other@example.org' })).statusCode, 400)
  const sent = await post(SIGNUP_REQUEST_PATH, request)
  assert.equal(sent.statusCode, 202, sent.body)
  const duplicate = await post(SIGNUP_REQUEST_PATH, { email: 'staff@example.org' })
  assert.equal(duplicate.body, sent.body)
  assert.equal((await post(SIGNUP_REQUEST_PATH, request)).statusCode, 202)
  await eventually(() => messages.length > 0, 'the verification mail')
  const [mail] = messages
  assert.equal(mail.to, 'private@example.org')
  assert.match(mail.subject, /メールアドレス確認/)
  assert.match(mail.html, /lang="ja"/)
  assert.match(signupMessage(mail.to, 'https://folio.example', 'test-token', 'zh-CN').text, /验证邮箱/)
  const token = tokenOf(mail)
  assert.ok(mail.html.includes('https://folio.example/wiki/signup#' + token))
  const pending = (await db.query('SELECT * FROM signup_requests WHERE email=$1', [mail.to])).rows[0]
  assert.equal(pending.sends, 1)
  assert.deepEqual(pending.token_hash, createHash('sha256').update(token).digest())
  assert.equal((await db.query('SELECT id FROM users')).rowCount, 1)
  assert.equal(json<{ email: string }>(await post(SIGNUP_VERIFY_PATH, { token })).email, mail.to)
  assert.equal((await post(SIGNUP_VERIFY_PATH, { token })).headers['cache-control'], 'no-store')
  const body = { ...account, token }
  assert.equal((await post(SIGNUP_COMPLETE_PATH, { ...body, orgNodeId: company.id })).statusCode, 400)
  assert.equal((await post(SIGNUP_COMPLETE_PATH, { ...body, username: 'STAFF' })).statusCode, 409)
  assert.equal((await post(SIGNUP_COMPLETE_PATH, { ...body, password: 'short' })).statusCode, 400)
  assert.equal((await post(SIGNUP_COMPLETE_PATH, body, { origin: 'https://evil.example' })).statusCode, 403)
  const results = await Promise.all([post(SIGNUP_COMPLETE_PATH, body), post(SIGNUP_COMPLETE_PATH, body)])
  assert.deepEqual(results.map(r => r.statusCode).sort(), [201, 400], results.map(r => r.body).join())
  const created = results.find(r => r.statusCode === 201)!
  const cookie = extractSessionCookie(created.headers)
  assert.match(cookie, /^__Host-/)
  const get = (path: string) => app.inject({ method: 'GET', url: '/wiki' + path, headers: { cookie } })
  const session = json<Session>(await get(SESSION_PATH))
  assert.equal(session.user?.email, mail.to)
  assert.deepEqual(session.abilities.organization, [])
  assert.equal(session.abilities.global.includes('people.read'), false)
  const { spaces } = json<{ spaces: SpaceSummary[] }>(await get(SPACES_PATH))
  assert.equal(spaces.length, 1)
  assert.equal(spaces[0]!.kind, 'personal')
  assert.equal(spaces[0]!.ownerId, session.user?.id)
  assert.equal((await post(DOCS_PATH, { spaceId: spaces[0]!.id, title: 'Only me' }, { cookie })).statusCode, 201)
  for (const id of [company.id, other.id]) {
    assert.equal((await get(spacePath(id))).statusCode, 404)
    assert.equal((await post(DOCS_PATH, { spaceId: id, title: 'Forbidden' }, { cookie })).statusCode, 403)
  }
  assert.deepEqual(json<SearchResults>(await get(searchPath({ q: 'handbook' }))).hits, [])
  assert.equal((await get(PEOPLE_PATH + '?q=staff')).statusCode, 403)
  assert.equal((await get(USERS_PATH)).statusCode, 403)
  assert.equal((await post(SIGNUP_REQUEST_PATH, request, { cookie })).statusCode, 409)
  assert.equal((await post(SIGNUP_VERIFY_PATH, { token })).statusCode, 400)
  assert.equal((await post(PASSWORD_SESSION_PATH, { username: 'PRIVATE@EXAMPLE.ORG', password: account.password })).statusCode, 200)
  assert.equal((await post(PASSWORD_SESSION_PATH, { username: 'staff@example.org', password: TEST_PASSWORD })).statusCode, 401)
  await assert.rejects(accounts.provision({
    tenantId: '11111111-1111-4111-8111-111111111111', objectId: '22222222-2222-4222-8222-222222222222',
    name: 'Another user', username: account.username, email: 'another@example.org', givenName: null,
  }), { code: 'conflict' })
  assert.equal((await db.query('SELECT * FROM user_identities WHERE user_id=$1', [session.user?.id])).rowCount, 0)
  const audit = (await db.query("SELECT * FROM audit_log WHERE action = 'auth.signup'")).rows
  assert.equal(audit.length, 1)
  assert.equal(JSON.stringify(audit).includes(token), false)
  assert.equal(JSON.stringify(audit).includes(account.password), false)
  assert.equal(messages.length, 1)
  assert.equal((await db.query("SELECT id FROM users WHERE self_registered AND email_verified_at IS NOT NULL")).rowCount, 1)
})

test('expired links, resend invalidation, request limits and recovery of queued mail', async t => {
  const received: MailMessage[] = []
  let fail = true
  const harness = await createTestHarness({ signupEnabled: true, mailer: async mail => {
    if (fail) { fail = false; throw new Error('temporary mail outage') }
    received.push(mail)
  } })
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const send = () => app.inject({ method: 'POST', url: SIGNUP_REQUEST_PATH, payload: { email: 'test@example.org' } })
  const verify = (mail: MailMessage) => app.inject({ method: 'POST', url: SIGNUP_VERIFY_PATH, payload: { token: tokenOf(mail) } })
  assert.equal((await send()).statusCode, 202)
  await eventually(async () => (await db.query("SELECT 1 FROM signup_requests WHERE attempts=1 AND next_attempt_at < now()+interval '1 min'")).rowCount === 1, 'the failed send')
  await db.query('UPDATE signup_requests SET next_attempt_at=now()')
  await send()
  await eventually(() => received.length === 1, 'the retried mail')
  assert.equal((await verify(received[0])).statusCode, 200)
  await db.query("UPDATE signup_requests SET requested_at=now()-interval '2 minutes'")
  await send()
  await eventually(() => received.length === 2, 'the second mail')
  assert.equal((await verify(received[0])).statusCode, 400)
  await db.query("UPDATE signup_requests SET expires_at=now()-interval '1 minute'")
  assert.equal((await verify(received[1])).statusCode, 400)
  for (let n = 0; n < 25; n++) await send()
  const blocked = await send()
  assert.equal(blocked.statusCode, 429)
  assert.ok(blocked.headers['retry-after'])
})
