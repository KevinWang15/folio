import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { BINDINGS_PATH } from '#shared/access.ts'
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
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { createApp } from '../backend/app.ts'
import { ADMINISTRATOR, bindSystemRole, systemRoleId } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import {
  createWebPushService,
  ensureVapidKeypair,
  generateVapidKeypair,
  parsePushEndpoint,
  signVapidAuthorization,
} from '../backend/notifications/push.ts'
import { createFallbackSearch } from '../backend/search/index.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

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
    subject: 'https://folio.example.com',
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

  const payload = JSON.parse(Buffer.from(unsigned.split('.')[1]!, 'base64url').toString('utf8')) as {
    aud: string
    sub: string
    exp: number
  }
  assert.equal(payload.aud, 'https://fcm.googleapis.com')
  assert.equal(payload.sub, 'https://folio.example.com')
  assert.equal(payload.exp, 1_700_003_600)
})

test('zero-data Web Push end-to-end: VAPID wake-up pings, zero payload leak, test push, 410 pruning, cross-user transfer, and disabled mode', async t => {
  const received: Array<{ path: string; method: string; auth: string; ttl: string; body: string; contentLength: string }> = []
  let nextStatus = 201
  const mockRelay = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      received.push({
        path: req.url ?? '',
        method: req.method ?? '',
        auth: String(req.headers.authorization ?? ''),
        ttl: String(req.headers.ttl ?? ''),
        contentLength: String(req.headers['content-length'] ?? ''),
        body: Buffer.concat(chunks).toString('utf8'),
      })
      res.writeHead(nextStatus).end()
    })
  })
  await new Promise<void>(resolve => mockRelay.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => mockRelay.close(() => resolve())))
  const relayPort = (mockRelay.address() as AddressInfo).port
  const localEndpoint = `http://127.0.0.1:${relayPort}/wpush/browser-1`

  // 1. Disabled mode returns enabled=false and 503 on subscription
  const disabledHarness = await createTestHarness({ site: 'https://folio.example.com', webPushEnabled: false })
  t.after(() => disabledHarness.close())

  const vapid1 = await ensureVapidKeypair(disabledHarness.db)
  const vapid2 = await ensureVapidKeypair(disabledHarness.db)
  assert.equal(vapid1.publicKey, vapid2.publicKey, 'singleton VAPID keypair must persist stably')

  const accountsDisabled = createAccounts(disabledHarness.db)
  await accountsDisabled.setPassword({ username: 'duser', password: 'Password123!', name: 'D User' })
  const dLogin = await disabledHarness.folio.app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'duser', password: 'Password123!' },
  })
  const dCookie = extractSessionCookie(dLogin.headers)
  const dConfig = (await disabledHarness.folio.app.inject({ method: 'GET', url: PUSH_CONFIG_PATH, headers: { cookie: dCookie } })).json<PushConfigResponse>()
  assert.deepEqual(dConfig, { enabled: false, vapidPublicKey: null })
  assert.equal((await disabledHarness.folio.app.inject({
    method: 'PUT',
    url: PUSH_SUBSCRIPTION_PATH,
    headers: { cookie: dCookie },
    payload: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' },
  })).statusCode, 503)

  // 2. Live app backed by the same DB with allowLocal WebPush pointing at our local mock relay
  const pushService = createWebPushService({
    db: disabledHarness.db,
    subject: 'https://folio.example.com',
    vapidPublicKey: vapid1.publicKey,
    vapidPrivateKey: vapid1.privateKey,
    allowLocal: true,
  })
  const liveFolio = await createApp({
    config: {
      port: 0,
      host: '127.0.0.1',
      basePath: '',
      databaseUrl: '',
      meilisearch: null,
      auth: null,
      signupEnabled: false,
      site: 'https://folio.example.com',
      allowedOrigins: [],
      attachmentsDir: disabledHarness.attachmentsDir,
      trustProxy: false,
      webPushEnabled: true,
      commit: 'local',
      production: false,
    },
    db: disabledHarness.db,
    searchOverride: createFallbackSearch(disabledHarness.db),
    webPushOverride: pushService,
  })
  t.after(async () => {
    await liveFolio.collab.close()
    await liveFolio.app.close()
  })

  const { app } = liveFolio
  const accounts = createAccounts(disabledHarness.db)
  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Admin' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Author' })
  await transaction(disabledHarness.db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }
  })

  const login = async (username: string) => {
    const res = await app.inject({
      method: 'POST',
      url: PASSWORD_SESSION_PATH,
      payload: { username, password: 'Password123!' },
    })
    assert.equal(res.statusCode, 200)
    return extractSessionCookie(res.headers)
  }
  const adaCookie = await login('ada')
  const bobCookie = await login('bob')

  // GET /config exposes persisted VAPID public key
  const cfg = (await app.inject({ method: 'GET', url: PUSH_CONFIG_PATH, headers: { cookie: adaCookie } })).json<PushConfigResponse>()
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.vapidPublicKey, vapid1.publicKey)

  // Reject SSRF endpoint, accept valid local endpoint
  assert.equal((await app.inject({
    method: 'PUT',
    url: PUSH_SUBSCRIPTION_PATH,
    headers: { cookie: adaCookie },
    payload: { endpoint: 'https://evil.invalid/push' },
  })).statusCode, 400)

  const subRes = await app.inject({
    method: 'PUT',
    url: PUSH_SUBSCRIPTION_PATH,
    headers: { cookie: adaCookie },
    payload: { endpoint: localEndpoint },
  })
  assert.equal(subRes.statusCode, 200)
  assert.deepEqual(subRes.json<UpsertPushSubscriptionResponse>(), { subscribed: true, pushService: 'Local test push' })

  // Test push sends zero-data VAPID ping and /latest consumes pending test marker
  const testRes = await app.inject({
    method: 'POST',
    url: PUSH_TEST_PATH,
    headers: { cookie: adaCookie },
    payload: { endpoint: localEndpoint },
  })
  assert.equal(testRes.statusCode, 200)
  const testBody = testRes.json<SendPushTestResponse>()
  assert.equal(testBody.ok, true)
  assert.equal(received.length, 1)
  assert.equal(received[0]?.body, '', 'Zero-data push must never send text payload to relay')
  assert.equal(received[0]?.contentLength, '0')
  assert.match(received[0]?.auth ?? '', /^vapid t=[^,]+, k=/)

  const latestTest = (await app.inject({
    method: 'GET',
    url: `${PUSH_LATEST_PATH}?endpoint=${encodeURIComponent(localEndpoint)}`,
    headers: { cookie: adaCookie },
  })).json<PushLatestResponse>()
  assert.equal(latestTest.kind, 'test')

  // Real notification wakes Ada's browser with empty ping and /latest formats the secret doc alert directly
  const space = (await app.inject({
    method: 'GET',
    url: `${SPACES_PATH}/personal`,
    headers: { cookie: adaCookie },
  })).json<SpaceSummary>()
  const doc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: { spaceId: space.id, title: 'Confidential Launch Plan', markdown: '# Plan' },
  })).json<DocumentDetail>()
  const commenterRoleId = await systemRoleId(disabledHarness.db, 'DocCommenter')
  assert.equal((await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: adaCookie },
    payload: { subject: { type: 'user', id: bob.id }, roleId: commenterRoleId, scope: { kind: 'document', documentId: doc.id, reach: 'self' } },
  })).statusCode, 201)

  const beforePings = received.length
  const commentRes = await app.inject({
    method: 'POST',
    url: docCommentsPath(doc.id),
    headers: { cookie: bobCookie },
    payload: { body: 'Hey @ada please review Q4 budget secret' },
  })
  assert.equal(commentRes.statusCode, 201)

  for (let i = 0; i < 30 && received.length <= beforePings; i++) {
    await new Promise(r => setTimeout(r, 25))
  }
  assert.equal(received.length, beforePings + 1)
  assert.equal(received.at(-1)?.body, '', 'Relay must receive zero confidential text')

  const latestReal = (await app.inject({
    method: 'GET',
    url: `${PUSH_LATEST_PATH}?endpoint=${encodeURIComponent(localEndpoint)}`,
    headers: { cookie: adaCookie },
  })).json<PushLatestResponse>()
  assert.equal(latestReal.kind, 'notification')
  assert.match(latestReal.title, /Confidential Launch Plan/)
  assert.match(latestReal.body, /Q4 budget secret/)
  assert.match(latestReal.href, new RegExp(`^/docs/${doc.id}\\?comment=`))
  assert.equal(latestReal.unreadCount, 1)

  // Cross-user endpoint transfer: Bob signs into the same browser and registers the same endpoint -> Ada no longer owns it
  assert.equal((await app.inject({
    method: 'PUT',
    url: PUSH_SUBSCRIPTION_PATH,
    headers: { cookie: bobCookie },
    payload: { endpoint: localEndpoint },
  })).statusCode, 200)
  assert.equal((await app.inject({
    method: 'POST',
    url: PUSH_TEST_PATH,
    headers: { cookie: adaCookie },
    payload: { endpoint: localEndpoint },
  })).statusCode, 404)

  // 410 Gone from relay automatically prunes expired subscription
  nextStatus = 410
  const expiredRes = (await app.inject({
    method: 'POST',
    url: PUSH_TEST_PATH,
    headers: { cookie: bobCookie },
    payload: { endpoint: localEndpoint },
  })).json<SendPushTestResponse>()
  assert.equal(expiredRes.ok, false)
  assert.equal(expiredRes.expired, true)
  const { rows: remaining } = await disabledHarness.db.query('SELECT id FROM push_subscriptions WHERE endpoint = $1', [localEndpoint])
  assert.equal(remaining.length, 0)

  // PAT scope check: notifications:read can GET /config and /latest, cannot PUT /subscription
  const readPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'Push Reader', permissions: { notifications: 'read' } },
  })).json<CreatedTokenResponse>()
  assert.equal((await app.inject({
    method: 'GET',
    url: PUSH_CONFIG_PATH,
    headers: { authorization: `Bearer ${readPat.secret}` },
  })).statusCode, 200)
  assert.equal((await app.inject({
    method: 'PUT',
    url: PUSH_SUBSCRIPTION_PATH,
    headers: { authorization: `Bearer ${readPat.secret}` },
    payload: { endpoint: localEndpoint },
  })).statusCode, 403)
})
