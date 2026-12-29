import assert from 'node:assert/strict'
import test from 'node:test'
import { DOCS_PATH, docPath, type DocumentDetail } from '#shared/documents.ts'
import { SESSION_PATH, TOKEN_SESSION_PATH, type Session } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, tokenPath, tokenRegeneratePath, type CreatedTokenResponse, type TokenPermissions } from '#shared/tokens.ts'
import { joinRoom, listen } from './collab.ts'
import { createTestHarness, extractSessionCookie, json } from './helpers.ts'

test('a personal access token can sign a browser in, with the token\'s limits', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const person = await harness.user('mira', { name: 'Mira Chen' })
  const asPerson = { cookie: person.cookie }
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: asPerson }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: asPerson, payload: { spaceId: personal.id, title: 'Notes', markdown: 'Hello' },
  }), 201)

  let made = 0
  const makeToken = async (permissions: TokenPermissions) => json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: asPerson, payload: { name: `agent ${++made}`, permissions, expiresInDays: 7 },
  }), 201)
  const signIn = (secret: string) => app.inject({ method: 'POST', url: TOKEN_SESSION_PATH, headers: { authorization: `Bearer ${secret}` } })
  const session = async (cookie: string) => json<Session>(await app.inject({ url: SESSION_PATH, headers: { cookie } }))
  const reader = await makeToken({ docs: 'read', spaces: 'read' })

  await t.test('only a Bearer token can make a token session', async () => {
    const refused = await app.inject({ method: 'POST', url: TOKEN_SESSION_PATH, headers: asPerson })
    assert.equal(json<{ code: string }>(refused, 403).code, 'tokenRequired')
    assert.equal((await signIn('flpat_not-a-real-token')).statusCode, 401)
  })

  const signedIn = await signIn(reader.secret)
  assert.equal(json<Session>(signedIn).user?.username, 'mira')
  const tokenCookie = extractSessionCookie(signedIn.headers)

  await t.test('the session reports and enforces the token\'s permissions', async () => {
    const limited = await session(tokenCookie)
    assert.deepEqual(limited.permissions, { docs: 'read', spaces: 'read' })
    // Search offers only what the token can read; the person, without the token, also finds comments.
    assert.deepEqual(limited.searchTypes, ['document', 'space'])
    assert.ok((await session(person.cookie)).searchTypes.includes('comment'))
    assert.equal((await app.inject({ url: docPath(page.id), headers: { cookie: tokenCookie } })).statusCode, 200)
    const write = await app.inject({ method: 'POST', url: DOCS_PATH, headers: { cookie: tokenCookie }, payload: { spaceId: personal.id, title: 'Nope' } })
    assert.equal(json<{ code: string }>(write, 403).code, 'missingPermission')
  })

  await t.test('a token session cannot manage tokens', async () => {
    assert.equal(json<{ code: string }>(await app.inject({ url: TOKENS_PATH, headers: { cookie: tokenCookie } }), 403).code, 'sessionRequired')
  })

  await t.test('live collaboration accepts the session when the token can read pages', async t => {
    const room = await listen(harness)
    const client = await joinRoom(t, room(page.id), tokenCookie)
    client.ws.close()
    const noDocs = await makeToken({ spaces: 'read' })
    const noDocsCookie = extractSessionCookie((await signIn(noDocs.secret)).headers)
    await assert.rejects(joinRoom(t, room(page.id), noDocsCookie), /refused/)
  })

  await t.test('regenerating or revoking the token ends its sessions', async () => {
    const regenerated = json<CreatedTokenResponse>(await app.inject({ method: 'POST', url: tokenRegeneratePath(reader.token.id), headers: asPerson }))
    assert.equal((await session(tokenCookie)).user, null)
    const fresh = extractSessionCookie((await signIn(regenerated.secret)).headers)
    assert.equal((await session(fresh)).user?.username, 'mira')
    assert.equal((await app.inject({ method: 'DELETE', url: tokenPath(reader.token.id), headers: asPerson })).statusCode, 204)
    assert.equal((await session(fresh)).user, null)
  })
})
