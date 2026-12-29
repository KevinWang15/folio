import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import { DOCS_PATH, docCommentsPath, type DocumentDetail } from '#shared/documents.ts'
import {
  PUSH_CONFIG_PATH,
  PUSH_LATEST_PATH,
  PUSH_SUBSCRIPTION_PATH,
  PUSH_TEST_PATH,
  type PushConfigResponse,
  type PushLatestResponse,
  type SendPushTestResponse,
  type UpsertPushSubscriptionResponse,
} from '#shared/push.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { bindSystemRole } from '../backend/access/roles.ts'
import {
  createWebPushService,
  ensureVapidKeypair,
  generateVapidKeypair,
  parsePushEndpoint,
  signVapidAuthorization,
} from '../backend/notifications/push.ts'
import { createTestHarness, eventually, json } from './helpers.ts'

const SITE = 'https://folio.example.com'

test('parsePushEndpoint enforces vendor relay SSRF allowlist', () => {
  assert.equal(parsePushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')?.pushService, 'Chrome (FCM)')
  assert.equal(parsePushEndpoint('https://android.googleapis.com/gcm/send/abc')?.pushService, 'Chrome (FCM)')
  assert.equal(parsePushEndpoint('https://wns2-bl2p.notify.windows.com/w/?token=xyz')?.pushService, 'Edge (WNS)')
  assert.equal(parsePushEndpoint('https://web.push.apple.com/Q12345')?.pushService, 'Safari (APNs)')
  assert.equal(parsePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')?.pushService, 'Firefox (Autopush)')

  // Reject arbitrary / internal / insecure / malformed endpoints
  assert.equal(parsePushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), null)
  assert.equal(parsePushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc'), null)
  assert.equal(parsePushEndpoint('https://169.254.169.254/latest/meta-data/'), null)
  assert.equal(parsePushEndpoint('https://evil.example.com/push'), null)
  assert.equal(parsePushEndpoint('https://notify.windows.com/w/?token=xyz'), null)
  assert.equal(parsePushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc'), null)
  assert.equal(parsePushEndpoint('https://fcm.googleapis.com/fcm/send/abc#frag'), null)
  assert.equal(parsePushEndpoint('http://127.0.0.1:9999/push'), null)
  assert.equal(parsePushEndpoint('http://127.0.0.1:9999/push', { allowLocal: true })?.pushService, 'Local test push')
})

test('VAPID ES256 JWT signs and cryptographically verifies with raw P-256 public key', () => {
  const { publicKey, privateKeyPem } = generateVapidKeypair()
  const rawPub = Buffer.from(publicKey, 'base64url')
  assert.equal(rawPub.length, 65)
  assert.equal(rawPub[0], 0x04)

  const privateKeyObj = createPrivateKey(privateKeyPem)
  const publicKeyObj = createPublicKey(privateKeyObj)
  const auth = signVapidAuthorization({
    audience: 'https://fcm.googleapis.com',
    subject: SITE,
    publicKey,
    privateKey: privateKeyObj,
    nowSeconds: 1_700_000_000,
  })
  const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(auth)
  assert.ok(match, `Unexpected VAPID header: ${auth}`)
  assert.equal(match[3], publicKey)
  const unsigned = match[1]!
  const sig = Buffer.from(match[2]!, 'base64url')
  assert.equal(sig.length, 64)
  assert.equal(verify('sha256', Buffer.from(unsigned), { key: publicKeyObj, dsaEncoding: 'ieee-p1363' }, sig), true)

  const payload = JSON.parse(Buffer.from(unsigned.split('.')[1]!, 'base64url').toString('utf8')) as { aud: string; sub: string; exp: number }
  assert.deepEqual(payload, { aud: 'https://fcm.googleapis.com', sub: SITE, exp: 1_700_003_600 })
})

/** A push relay on localhost, a Folio that may push to it, and Ada's browser subscribed through it. */
async function pushFixture(t: TestContext) {
  const received: Array<{ auth: string; body: string; contentLength: string }> = []
  const relay = { status: 201 }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      received.push({
        auth: String(req.headers.authorization ?? ''),
        contentLength: String(req.headers['content-length'] ?? ''),
        body: Buffer.concat(chunks).toString('utf8'),
      })
      res.writeHead(relay.status).end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const harness = await createTestHarness({
    site: SITE,
    webPush: async db => {
      const { publicKey, privateKey } = await ensureVapidKeypair(db)
      return createWebPushService({ db, subject: SITE, vapidPublicKey: publicKey, vapidPrivateKey: privateKey, allowLocal: true })
    },
  })
  t.after(() => harness.close())
  const { app } = harness.folio
  const ada = await harness.user('ada')
  const bob = await harness.user('bob')
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/wpush/browser-1`
  const subscribe = (cookie: string, url = endpoint) =>
    app.inject({ method: 'PUT', url: PUSH_SUBSCRIPTION_PATH, headers: { cookie }, payload: { endpoint: url } })
  const sendTest = (cookie: string) => app.inject({ method: 'POST', url: PUSH_TEST_PATH, headers: { cookie }, payload: { endpoint } })
  const latest = async (cookie: string) =>
    json<PushLatestResponse>(await app.inject({ url: `${PUSH_LATEST_PATH}?endpoint=${encodeURIComponent(endpoint)}`, headers: { cookie } }))
  assert.deepEqual(json<UpsertPushSubscriptionResponse>(await subscribe(ada.cookie)), { subscribed: true, pushService: 'Local test push' })
  return { harness, app, ada, bob, endpoint, received, relay, subscribe, sendTest, latest }
}

test('with Web Push off, Folio offers no push and refuses subscriptions', async t => {
  const harness = await createTestHarness({ site: SITE, webPushEnabled: false })
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('duser')
  assert.deepEqual(json<PushConfigResponse>(await app.inject({ url: PUSH_CONFIG_PATH, headers: { cookie } })), { enabled: false, vapidPublicKey: null })
  const subscribe = await app.inject({ method: 'PUT', url: PUSH_SUBSCRIPTION_PATH, headers: { cookie }, payload: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' } })
  assert.equal(subscribe.statusCode, 503)
})

test('browsers get the stored VAPID key and subscribe only through push services Folio trusts', async t => {
  const { harness, app, ada, subscribe } = await pushFixture(t)
  const config = json<PushConfigResponse>(await app.inject({ url: PUSH_CONFIG_PATH, headers: { cookie: ada.cookie } }))
  assert.equal(config.enabled, true)
  assert.equal(config.vapidPublicKey, (await ensureVapidKeypair(harness.db)).publicKey, 'the VAPID key pair is made once and kept')
  assert.equal((await subscribe(ada.cookie, 'https://evil.invalid/push')).statusCode, 400)
})

test('a test push is an empty, signed ping, and the browser then fetches what it was for', async t => {
  const { ada, received, sendTest, latest } = await pushFixture(t)
  assert.equal(json<SendPushTestResponse>(await sendTest(ada.cookie)).ok, true)
  assert.equal(received.length, 1)
  assert.equal(received[0]?.body, '', 'the relay never receives text')
  assert.equal(received[0]?.contentLength, '0')
  assert.match(received[0]?.auth ?? '', /^vapid t=[^,]+, k=/)
  assert.equal((await latest(ada.cookie)).kind, 'test')
})

test('a notification wakes the browser without sending its text to the relay', async t => {
  const { harness, app, ada, bob, received, latest } = await pushFixture(t)
  const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie: ada.cookie } }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: ada.cookie }, payload: { spaceId: space.id, title: 'Confidential Launch Plan', markdown: '# Plan' },
  }), 201)
  await bindSystemRole(harness.db, { type: 'user', id: bob.id }, 'DocCommenter', { kind: 'document', documentId: page.id })
  json(await app.inject({
    method: 'POST', url: docCommentsPath(page.id), headers: { cookie: bob.cookie }, payload: { body: 'Hey @ada please review Q4 budget secret' },
  }), 201)
  await eventually(() => received.length === 1, 'the push')
  assert.equal(received[0]?.body, '', 'the relay never receives text')
  const pushed = await latest(ada.cookie)
  assert.equal(pushed.kind, 'notification')
  assert.match(pushed.title, /Confidential Launch Plan/)
  assert.match(pushed.body, /Q4 budget secret/)
  assert.match(pushed.href, new RegExp(`^/docs/${page.id}\\?comment=`))
  assert.equal(pushed.unreadCount, 1)
})

test('an endpoint belongs to whoever subscribed it last', async t => {
  const { ada, bob, subscribe, sendTest } = await pushFixture(t)
  json(await subscribe(bob.cookie))
  assert.equal((await sendTest(ada.cookie)).statusCode, 404)
})

test('a relay that answers 410 Gone ends the subscription', async t => {
  const { harness, ada, endpoint, relay, sendTest } = await pushFixture(t)
  relay.status = 410
  const expired = json<SendPushTestResponse>(await sendTest(ada.cookie))
  assert.equal(expired.ok, false)
  assert.equal(expired.expired, true)
  assert.equal((await harness.db.query('SELECT id FROM push_subscriptions WHERE endpoint = $1', [endpoint])).rowCount, 0)
})

test('a notifications:read token can read push settings but not subscribe', async t => {
  const harness = await createTestHarness({ site: SITE })
  t.after(() => harness.close())
  const { app } = harness.folio
  const ada = await harness.user('ada')
  const { secret } = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: ada.cookie }, payload: { name: 'Push Reader', permissions: { notifications: 'read' } },
  }), 201)
  const headers = { authorization: `Bearer ${secret}` }
  assert.equal((await app.inject({ url: PUSH_CONFIG_PATH, headers })).statusCode, 200)
  const subscribe = await app.inject({ method: 'PUT', url: PUSH_SUBSCRIPTION_PATH, headers, payload: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' } })
  assert.equal(subscribe.statusCode, 403)
})
