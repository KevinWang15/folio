import '../backend/env.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import WebSocket from 'ws'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { ORG_PATH, type OrgTreeView } from '../shared/access.ts'
import {
  DOCS_PATH,
  SHARES_RESOLVE_PATH,
  docPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
  type DocumentVersionSummary,
  type VersionDiffResponse,
} from '../shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '../shared/notifications.ts'
import { SEARCH_PATH, type SearchResults } from '../shared/search.ts'
import { PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '../shared/tokens.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

const MEILI_URL = process.env.MEILI_URL ?? 'http://127.0.0.1:7701'
const MEILI_API_KEY = process.env.MEILI_API_KEY ?? 'folio-development-master-key'

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, 0)
  syncProtocol.writeUpdate(enc, update)
  return encoding.toUint8Array(enc)
}

function connectYjs(url: string, cookie: string): Promise<{ ws: WebSocket; doc: Y.Doc; waitClosed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc()
    const ws = new WebSocket(url, { headers: { cookie } })
    ws.binaryType = 'arraybuffer'
    let closedResolve!: (code: number) => void
    const waitClosed = new Promise<number>(res => { closedResolve = res })
    ws.on('close', code => closedResolve(code))
    ws.on('error', reject)
    ws.on('message', (raw, binary) => {
      if (!binary) return
      const data = new Uint8Array(raw as ArrayBuffer)
      const dec = decoding.createDecoder(data)
      const msgType = decoding.readVarUint(dec)
      if (msgType === 0) {
        const enc = encoding.createEncoder()
        encoding.writeVarUint(enc, 0)
        const kind = syncProtocol.readSyncMessage(dec, enc, doc, ws)
        if (kind === syncProtocol.messageYjsSyncStep2) resolve({ ws, doc, waitClosed })
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(enc))
        }
      }
    })
    ws.on('open', () => {
      const frame = encoding.createEncoder()
      encoding.writeVarUint(frame, 0)
      syncProtocol.writeSyncStep1(frame, doc)
      ws.send(encoding.toUint8Array(frame))
    })
  })
}

test('spaces, documents, shares, versions, comments, Yjs collab, Meilisearch RBAC & MCP', async t => {
  const indexName = `folio_test_${randomBytes(4).toString('hex')}`
  const harness = await createTestHarness({
    meilisearch: { url: MEILI_URL, apiKey: MEILI_API_KEY, index: indexName },
  })
  t.after(async () => {
    await harness.close()
    // Clean up temporary Meilisearch index
    await fetch(`${MEILI_URL}/indexes/${indexName}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${MEILI_API_KEY}` },
    }).catch(() => undefined)
  })

  const { db, folio } = harness
  const { app, collab } = folio
  const accounts = createAccounts(db)

  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Admin' })
  const linus = await accounts.setPassword({ username: 'linus', password: 'Password123!', name: 'Linus Engineer' })
  const sam = await accounts.setPassword({ username: 'sam', password: 'Password123!', name: 'Sam Outsider' })

  await transaction(db, async client => {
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
  const linusCookie = await login('linus')
  const samCookie = await login('sam')

  // 1. Personal Space isolation: Linus's personal space is invisible to Sam
  const linusPersonal = (await app.inject({ method: 'GET', url: `${SPACES_PATH}/personal`, headers: { cookie: linusCookie } })).json<SpaceSummary>()
  assert.equal(linusPersonal.kind, 'personal')

  const samSpaces = (await app.inject({ method: 'GET', url: SPACES_PATH, headers: { cookie: samCookie } })).json<{ spaces: SpaceSummary[] }>()
  assert.equal(samSpaces.spaces.some(s => s.id === linusPersonal.id), false)

  // 2. Create Engineering org & space, grant Linus editor and Sam read-only on a doc
  const orgTree = (await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie: adaCookie } })).json<OrgTreeView>()
  const engOrgRes = await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adaCookie },
    payload: { parentId: orgTree.rootId, name: 'Engineering' },
  })
  assert.equal(engOrgRes.statusCode, 201)
  const engOrg = engOrgRes.json<OrgTreeView>().nodes.find(n => n.name === 'Engineering')!
  assert.ok(engOrg)

  const engSpace = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'Engineering Wiki', orgNodeId: engOrg.id },
  })).json<SpaceSummary>()

  await transaction(db, async client => {
    await bindSystemRole(client, { type: 'user', id: linus.id }, 'SpaceEditor', { kind: 'space', spaceId: engSpace.id })
    await bindSystemRole(client, { type: 'user', id: linus.id }, 'DocEditor', { kind: 'space', spaceId: engSpace.id })
  })

  // 3. Create parent & child docs, verify move cycle protection, export Markdown
  const parentDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: linusCookie },
    payload: { spaceId: engSpace.id, title: 'Quantum Architecture RFC', markdown: '# Quantum\n\nInitial draft for @sam.' },
  })).json<DocumentDetail>()

  const childDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: linusCookie },
    payload: { spaceId: engSpace.id, parentId: parentDoc.id, title: 'Sub-spec', markdown: 'Details' },
  })).json<DocumentDetail>()

  // Moving parent under its own child must be rejected (cycle detection)
  const cycleRes = await app.inject({
    method: 'POST',
    url: `${docPath(parentDoc.id)}/move`,
    headers: { cookie: linusCookie },
    payload: { targetParentId: childDoc.id },
  })
  assert.equal(cycleRes.statusCode, 400)

  const exportRes = await app.inject({
    method: 'GET',
    url: `${docPath(parentDoc.id)}/export?format=md`,
    headers: { cookie: linusCookie },
  })
  assert.equal(exportRes.statusCode, 200)
  assert.match(exportRes.body, /Quantum Architecture RFC/)

  // 4. Version Control: save content, named version, diff, and restore
  await app.inject({
    method: 'PUT',
    url: `${docPath(parentDoc.id)}/content`,
    headers: { cookie: linusCookie },
    payload: { markdown: '# Quantum\n\nUpdated consensus algorithm.', createSnapshot: true, changeSummary: 'Add consensus' },
  })

  const namedVer = (await app.inject({
    method: 'POST',
    url: `${docPath(parentDoc.id)}/versions`,
    headers: { cookie: linusCookie },
    payload: { label: 'v2.0 Frozen Spec' },
  })).json<DocumentVersionSummary>()
  assert.equal(namedVer.isNamed, true)

  const versions = (await app.inject({
    method: 'GET',
    url: `${docPath(parentDoc.id)}/versions`,
    headers: { cookie: linusCookie },
  })).json<{ versions: DocumentVersionSummary[] }>().versions
  assert.ok(versions.length >= 2)

  const diffRes = (await app.inject({
    method: 'GET',
    url: `${docPath(parentDoc.id)}/versions/diff?from=${versions.at(-1)!.id}&to=${versions[0]!.id}`,
    headers: { cookie: linusCookie },
  })).json<VersionDiffResponse>()
  assert.ok(diffRes.additions > 0 || diffRes.deletions > 0)

  // 5. Comments + @mention notification
  const commentRes = await app.inject({
    method: 'POST',
    url: `${docPath(parentDoc.id)}/comments`,
    headers: { cookie: linusCookie },
    payload: { quoteText: 'consensus algorithm', body: 'Hey @ada please review this section!' },
  })
  assert.equal(commentRes.statusCode, 201)

  const adaNotifs = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: adaCookie },
  })).json<NotificationsResponse>()
  assert.ok(adaNotifs.unreadCount >= 1)

  // 6. Password-protected Share Link (accessible without login when correct password supplied)
  const shareLink = (await app.inject({
    method: 'POST',
    url: `${docPath(parentDoc.id)}/shares`,
    headers: { cookie: adaCookie },
    payload: { role: 'viewer', accessScope: 'anyone', password: 'secret-pass', allowExport: false, expiresInDays: 7 },
  })).json<CreatedShareLinkResponse>()

  const wrongPass = await app.inject({
    method: 'POST',
    url: SHARES_RESOLVE_PATH,
    payload: { token: shareLink.token, password: 'wrong' },
  })
  assert.equal(wrongPass.statusCode, 401)
  assert.equal(wrongPass.json<{ code: string }>().code, 'sharePasswordInvalid')

  const rightPass = await app.inject({
    method: 'POST',
    url: SHARES_RESOLVE_PATH,
    payload: { token: shareLink.token, password: 'secret-pass' },
  })
  assert.equal(rightPass.statusCode, 200)
  assert.equal(rightPass.json<{ document: DocumentDetail }>().document.id, parentDoc.id)

  // 7. Meilisearch indexing & RBAC search isolation
  await folio.sync.reindexAll()
  // Give Meilisearch a moment if async task commit is finishing (reindexAll awaits tasks already)
  const linusSearch = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=Quantum`,
    headers: { cookie: linusCookie },
  })).json<SearchResults>()
  assert.ok(linusSearch.hits.some(h => h.id === parentDoc.id), 'Authorized user should find Quantum RFC')

  const samSearch = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=Quantum`,
    headers: { cookie: samCookie },
  })).json<SearchResults>()
  assert.equal(samSearch.hits.some(h => h.id === parentDoc.id), false, 'Unauthorized outsider must NOT see Engineering RFC in search')

  // 8. Real-time Yjs WebSocket collaboration + read-only enforcement + restore eviction (4001)
  // Grant Sam read-only DocReviewer on parentDoc
  await transaction(db, async client => {
    await bindSystemRole(client, { type: 'user', id: sam.id }, 'DocReviewer', { kind: 'document', documentId: parentDoc.id })
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  collab.attach(app.server)
  const address = app.server.address()
  assert.ok(address && typeof address === 'object')
  const wsUrl = `ws://127.0.0.1:${address.port}/ws/docs/${parentDoc.id}`

  const c1 = await connectYjs(wsUrl, linusCookie)
  const c2 = await connectYjs(wsUrl, samCookie)

  // Linus (editor) mutates Yjs doc -> Sam (viewer) receives update
  const paragraph = new Y.XmlElement('paragraph')
  const text = new Y.XmlText()
  text.insert(0, 'Hello live CRDT')
  paragraph.insert(0, [text])
  c1.doc.getXmlFragment('prosemirror').insert(0, [paragraph])
  c1.ws.send(encodeSyncUpdate(Y.encodeStateAsUpdate(c1.doc)))
  await new Promise(r => setTimeout(r, 150))
  const committed = c1.doc.getXmlFragment('prosemirror').toString()
  assert.match(committed, /Hello live CRDT/)
  assert.equal(c2.doc.getXmlFragment('prosemirror').toString(), committed)

  // Sam (read-only viewer) attempts unauthorized CRDT mutation -> server drops it, Linus does NOT see it
  const rogue = new Y.Doc()
  Y.applyUpdate(rogue, Y.encodeStateAsUpdate(c2.doc))
  const first = rogue.getXmlFragment('prosemirror').get(0) as Y.XmlElement
  const changed = first.get(0) as Y.XmlText
  changed.insert(0, 'Unauthorized ')
  c2.ws.send(encodeSyncUpdate(Y.encodeStateAsUpdate(rogue, Y.encodeStateVector(c2.doc))))
  await new Promise(r => setTimeout(r, 150))
  assert.equal(c1.doc.getXmlFragment('prosemirror').toString(), committed)

  // Restoring a historical version bumps yjs_epoch and evicts active WS room with code 4001!
  const restoreRes = await app.inject({
    method: 'POST',
    url: `${docPath(parentDoc.id)}/versions/${versions.at(-1)!.id}/restore`,
    headers: { cookie: linusCookie },
  })
  assert.equal(restoreRes.statusCode, 200)
  const closeCode = await c1.waitClosed
  assert.equal(closeCode, 4001)
  await c2.waitClosed

  // 9. MCP Server over Streamable HTTP with scoped flpat_ Bearer token
  const mcpPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: linusCookie },
    payload: { name: 'MCP Test', permissions: { docs: 'read', spaces: 'read' } },
  })).json<CreatedTokenResponse>()

  const mcpCall = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Bearer ${mcpPat.secret}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'whoami', arguments: {} },
    },
  })
  assert.equal(mcpCall.statusCode, 200)
  assert.match(mcpCall.body, /linus/)
})
