import assert from 'node:assert/strict'
import test from 'node:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import WebSocket from 'ws'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { createAccounts } from '../backend/auth/accounts.ts'
import { DOCS_PATH, type DocumentDetail } from '../shared/documents.ts'
import { PASSWORD_SESSION_PATH, SESSION_PATH, TOKEN_SESSION_PATH, type Session } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { TOKENS_PATH, tokenPath, tokenRegeneratePath, type CreatedTokenResponse, type TokenPermissions } from '../shared/tokens.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

// Resolves when the server has sent its document state, rejects when the upgrade is refused.
function syncs(url: string, cookie: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc()
    const ws = new WebSocket(url, { headers: { cookie } })
    ws.binaryType = 'arraybuffer'
    ws.on('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)))
    ws.on('error', reject)
    ws.on('message', (raw, binary) => {
      if (!binary) return
      const dec = decoding.createDecoder(new Uint8Array(raw as ArrayBuffer))
      if (decoding.readVarUint(dec) !== 0) return
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, 0)
      if (syncProtocol.readSyncMessage(dec, enc, doc, ws) === syncProtocol.messageYjsSyncStep2) resolve(ws)
    })
    ws.on('open', () => {
      const frame = encoding.createEncoder()
      encoding.writeVarUint(frame, 0)
      syncProtocol.writeSyncStep1(frame, doc)
      ws.send(encoding.toUint8Array(frame))
    })
  })
}

test('a personal access token can sign a browser in, with the token\'s limits', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app, collab } = harness.folio
  await createAccounts(harness.db).setPassword({ username: 'mira', password: 'Password123!', name: 'Mira Chen' })
  const login = await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username: 'mira', password: 'Password123!' } })
  const personCookie = extractSessionCookie(login.headers)
  const personal = (await app.inject({ method: 'GET', url: `${SPACES_PATH}/personal`, headers: { cookie: personCookie } })).json<SpaceSummary>()
  const doc = (await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: personCookie, origin: 'http://127.0.0.1:3000' },
    payload: { spaceId: personal.id, title: 'Notes', markdown: 'Hello' },
  })).json<DocumentDetail>()

  let made = 0
  const makeToken = async (permissions: TokenPermissions) => {
    const res = await app.inject({
      method: 'POST', url: TOKENS_PATH, headers: { cookie: personCookie, origin: 'http://127.0.0.1:3000' },
      payload: { name: `agent ${++made}`, permissions, expiresInDays: 7 },
    })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<CreatedTokenResponse>()
  }
  const signIn = (secret: string) => app.inject({ method: 'POST', url: TOKEN_SESSION_PATH, headers: { authorization: `Bearer ${secret}` } })

  const reader = await makeToken({ docs: 'read', spaces: 'read' })

  await t.test('only a Bearer token can make a token session', async () => {
    const res = await app.inject({ method: 'POST', url: TOKEN_SESSION_PATH, headers: { cookie: personCookie, origin: 'http://127.0.0.1:3000' } })
    assert.equal(res.statusCode, 403)
    assert.equal(res.json().code, 'tokenRequired')
    assert.equal((await signIn('flpat_not-a-real-token')).statusCode, 401)
  })

  const res = await signIn(reader.secret)
  assert.equal(res.statusCode, 200)
  const tokenCookie = extractSessionCookie(res.headers)
  assert.equal(res.json<Session>().user?.username, 'mira')

  await t.test('the session reports and enforces the token\'s permissions', async () => {
    const session = (await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: tokenCookie } })).json<Session>()
    assert.deepEqual(session.permissions, { docs: 'read', spaces: 'read' })
    // Search offers only what the token can read; the person, without the token, also finds comments.
    assert.deepEqual(session.searchTypes, ['document', 'space'])
    const person = (await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: personCookie } })).json<Session>()
    assert.ok(person.searchTypes.includes('comment'))
    const read = await app.inject({ method: 'GET', url: `${DOCS_PATH}/${doc.id}`, headers: { cookie: tokenCookie } })
    assert.equal(read.statusCode, 200)
    const write = await app.inject({
      method: 'POST', url: DOCS_PATH, headers: { cookie: tokenCookie, origin: 'http://127.0.0.1:3000' },
      payload: { spaceId: personal.id, title: 'Nope' },
    })
    assert.equal(write.statusCode, 403)
    assert.equal(write.json().code, 'missingPermission')
  })

  await t.test('a token session cannot manage tokens', async () => {
    const res = await app.inject({ method: 'GET', url: TOKENS_PATH, headers: { cookie: tokenCookie } })
    assert.equal(res.statusCode, 403)
    assert.equal(res.json().code, 'sessionRequired')
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  collab.attach(app.server)
  const address = app.server.address()
  assert.ok(address && typeof address === 'object')
  const wsUrl = `ws://127.0.0.1:${address.port}/ws/docs/${doc.id}`

  await t.test('live collaboration accepts the session when the token can read pages', async () => {
    const ws = await syncs(wsUrl, tokenCookie)
    ws.close()
    const noDocs = await makeToken({ spaces: 'read' })
    const noDocsCookie = extractSessionCookie((await signIn(noDocs.secret)).headers)
    await assert.rejects(syncs(wsUrl, noDocsCookie), /refused/)
  })

  await t.test('regenerating or revoking the token ends its sessions', async () => {
    const regenerated = await app.inject({ method: 'POST', url: tokenRegeneratePath(reader.token.id), headers: { cookie: personCookie, origin: 'http://127.0.0.1:3000' } })
    assert.equal(regenerated.statusCode, 200)
    assert.equal((await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: tokenCookie } })).json<Session>().user, null)
    const fresh = extractSessionCookie((await signIn(regenerated.json<CreatedTokenResponse>().secret)).headers)
    assert.equal((await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: fresh } })).json<Session>().user?.username, 'mira')
    await app.inject({ method: 'DELETE', url: tokenPath(reader.token.id), headers: { cookie: personCookie, origin: 'http://127.0.0.1:3000' } })
    assert.equal((await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: fresh } })).json<Session>().user, null)
  })
})
