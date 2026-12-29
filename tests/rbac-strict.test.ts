import '../backend/env.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { ORG_PATH, ROLES_PATH, type OrgTreeView, type RoleView } from '../shared/access.ts'
import { AI_CONVERSATIONS_PATH } from '../shared/ai.ts'
import {
  DOCS_PATH,
  FAVORITES_PATH,
  TEMPLATES_PATH,
  docPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
} from '../shared/documents.ts'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '../shared/attachments.ts'
import { NOTIFICATIONS_PATH } from '../shared/notifications.ts'
import { SEARCH_PATH, type SearchResults } from '../shared/search.ts'
import { PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { createTestHarness, extractSessionCookie, openShare } from './helpers.ts'

const MEILI_URL = process.env.MEILI_URL ?? 'http://127.0.0.1:7701'
const MEILI_API_KEY = process.env.MEILI_API_KEY ?? 'folio-development-master-key'

test('strict RBAC: zero unmodelled access, no owner bypass, private attachments, org anti-escalation, and share via policy.ts', async t => {
  const indexName = `folio_rbac_${randomBytes(4).toString('hex')}`
  const harness = await createTestHarness({
    meilisearch: { url: MEILI_URL, apiKey: MEILI_API_KEY, index: indexName },
  })
  t.after(async () => {
    await harness.close()
    await fetch(`${MEILI_URL}/indexes/${indexName}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${MEILI_API_KEY}` },
    }).catch(() => undefined)
  })

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Admin' })
  const alice = await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice Author' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Outsider' })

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
  const aliceCookie = await login('alice')
  const bobCookie = await login('bob')

  // 1. Anonymous user with ZERO org.read MUST NOT see root org node metadata
  const anonOrg = (await app.inject({ method: 'GET', url: ORG_PATH })).json<OrgTreeView>()
  assert.equal(anonOrg.nodes.length, 0, 'Anonymous caller with no org.read must see 0 org nodes')

  // 2. Setup private org + space + doc owned by Alice
  const orgTree = (await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie: adaCookie } })).json<OrgTreeView>()
  const secretOrg = (await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adaCookie },
    payload: { parentId: orgTree.rootId, name: 'SecretLab' },
  })).json<OrgTreeView>().nodes.find(n => n.name === 'SecretLab')!

  const secretSpace = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'Secret Lab Wiki', orgNodeId: secretOrg.id },
  })).json<SpaceSummary>()

  await transaction(db, async client => {
    await bindSystemRole(client, { type: 'user', id: alice.id }, 'SpaceEditor', { kind: 'space', spaceId: secretSpace.id })
    await bindSystemRole(client, { type: 'user', id: alice.id }, 'DocEditor', { kind: 'space', spaceId: secretSpace.id })
  })

  const aliceDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: aliceCookie },
    payload: { spaceId: secretSpace.id, title: 'TopSecret Launch Codes', markdown: 'Confidential blueprint alpha-99' },
  })).json<DocumentDetail>()

  // 3. Private attachment isolation (POST + GET strictly enforced through policy.ts!)
  // Genuine 1x1 transparent PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  )

  // Bob (no doc.write) CANNOT upload attachment to Alice's doc
  const bobUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${aliceDoc.id}`,
    headers: { cookie: bobCookie, 'content-type': 'image/png', 'x-attachment-filename': 'intrude.png' },
    payload: pngBytes,
  })
  assert.equal(bobUpload.statusCode, 404)

  // Alice (has doc.write) CAN upload attachment to her doc
  const aliceUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${aliceDoc.id}`,
    headers: { cookie: aliceCookie, 'content-type': 'image/png', 'x-attachment-filename': 'blueprint.png' },
    payload: pngBytes,
  })
  assert.equal(aliceUpload.statusCode, 201)
  const att = aliceUpload.json<UploadedAttachment>()

  // Unauthenticated & unauthorized Bob CANNOT download private document attachment -> 404
  assert.equal((await app.inject({ method: 'GET', url: att.url })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: att.url, headers: { cookie: bobCookie } })).statusCode, 404)
  // Authorized Alice CAN download -> 200
  assert.equal((await app.inject({ method: 'GET', url: att.url, headers: { cookie: aliceCookie } })).statusCode, 200)

  // Share link projected into policy.ts grants viewers the page and its files only.
  const viewerShare = (await app.inject({
    method: 'POST',
    url: `${docPath(aliceDoc.id)}/shares`,
    headers: { cookie: adaCookie },
    payload: { role: 'viewer', accessScope: 'anyone' },
  })).json<CreatedShareLinkResponse>()

  const session = await openShare(app, viewerShare.token)
  assert.equal((await app.inject({ method: 'GET', url: `${att.url}?shareRef=${session.ref}`, headers: { cookie: session.cookie } })).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: `${docPath(aliceDoc.id)}/versions?shareRef=${session.ref}`, headers: { cookie: session.cookie } })).statusCode, 403)
  assert.equal(
    (await app.inject({
      method: 'PUT',
      url: `${docPath(aliceDoc.id)}/content?shareRef=${session.ref}`, headers: { cookie: session.cookie },
      payload: { markdown: 'Should fail' },
    })).statusCode,
    403,
  )

  // 4. Revoking ALL of Alice's RBAC bindings immediately revokes listing, reading, AND searching her own docs!
  //    (Proves ZERO unconditional `OR owner_id = userId` bypass in SQL or Meilisearch!)
  await folio.sync.reindexAll()
  await db.query('DELETE FROM bindings WHERE user_id = $1', [alice.id])

  const aliceHomeAfterRevoke = (await app.inject({
    method: 'GET',
    url: `${DOCS_PATH}?view=all`,
    headers: { cookie: aliceCookie },
  })).json<{ documents: DocumentDetail[] }>()
  assert.equal(aliceHomeAfterRevoke.documents.some(d => d.id === aliceDoc.id), false, 'Revoked owner must NOT list previously owned doc')

  const totals = await app.inject({ url: `${DOCS_PATH}?counts=home&owner=mine`, headers: { cookie: aliceCookie } })
  assert.equal(totals.statusCode, 200)
  assert.deepEqual(totals.json().homeCounts, { recent: 0, owned: 0, shared: 0 })

  const aliceSpacesAfterRevoke = (await app.inject({
    method: 'GET',
    url: SPACES_PATH,
    headers: { cookie: aliceCookie },
  })).json<{ spaces: SpaceSummary[] }>()
  assert.equal(aliceSpacesAfterRevoke.spaces.length, 0, 'Revoked user must see 0 spaces (not even personal space without binding)')

  const aliceSearchAfterRevoke = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=TopSecret`,
    headers: { cookie: aliceCookie },
  })).json<SearchResults>()
  assert.equal(aliceSearchAfterRevoke.hits.length, 0, 'Revoked owner must get 0 Meilisearch hits for previously owned doc')

  // 5. Stripped global capabilities: with Member removed, EVERY self-service endpoint returns 403!
  assert.equal((await app.inject({ method: 'GET', url: NOTIFICATIONS_PATH, headers: { cookie: aliceCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'POST', url: `${NOTIFICATIONS_PATH}/read-all`, headers: { cookie: aliceCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: `${SPACES_PATH}/personal`, headers: { cookie: aliceCookie } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: AI_CONVERSATIONS_PATH, headers: { cookie: aliceCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: `${DOCS_PATH}?view=favorites`, headers: { cookie: aliceCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'PUT', url: `${FAVORITES_PATH}/doc/${aliceDoc.id}`, headers: { cookie: aliceCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: TEMPLATES_PATH, headers: { cookie: aliceCookie } })).statusCode, 403)

  // 6. Conditional `ownerIsPrincipal` RBAC binding grants Alice visibility ONLY on her own doc (NOT Ada's doc in the same space!)
  const adaDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: { spaceId: secretSpace.id, title: 'TopSecret Ada Private', markdown: 'Ada only alpha-99' },
  })).json<DocumentDetail>()
  await folio.sync.reindexAll()

  const ownReaderRole = (await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adaCookie },
    payload: {
      name: 'OwnDocReader',
      description: 'Read only docs owned by the principal',
      permissions: [{ capability: 'doc.read', conditions: [{ type: 'ownerIsPrincipal' }] }],
    },
  })).json<RoleView>()

  await db.query(
    `INSERT INTO bindings (subject, user_id, role_id, space_id) VALUES ('user', $1, $2, $3)`,
    [alice.id, ownReaderRole.id, secretSpace.id],
  )

  const aliceOwnSearch = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=TopSecret`,
    headers: { cookie: aliceCookie },
  })).json<SearchResults>()
  assert.equal(aliceOwnSearch.hits.some(h => h.id === aliceDoc.id), true, 'ownerIsPrincipal should allow Alice to search her own doc')
  assert.equal(aliceOwnSearch.hits.some(h => h.id === adaDoc.id), false, 'ownerIsPrincipal must NOT expose Ada doc in same space')

  // 7. Org move anti-escalation guard: org.write holder CANNOT move an org under a branch with descendants bindings without org-binding.write
  const branchA = (await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adaCookie },
    payload: { parentId: orgTree.rootId, name: 'BranchA' },
  })).json<OrgTreeView>().nodes.find(n => n.name === 'BranchA')!

  const branchB = (await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adaCookie },
    payload: { parentId: orgTree.rootId, name: 'BranchB' },
  })).json<OrgTreeView>().nodes.find(n => n.name === 'BranchB')!

  const orgWriterRole = (await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adaCookie },
    payload: {
      name: 'OrgStructureOnly',
      description: 'org.read + org.write without org-binding.write',
      permissions: [
        { capability: 'org.read', conditions: [] },
        { capability: 'org.write', conditions: [] },
      ],
    },
  })).json<RoleView>()

  // Bob gets org.write on root (descendants) WITHOUT org-binding.write, and a descendants binding exists on BranchA
  await db.query(
    `INSERT INTO bindings (subject, user_id, role_id, node_id, reach) VALUES ('user', $1, $2, $3, 'descendants')`,
    [bob.id, orgWriterRole.id, orgTree.rootId],
  )
  await transaction(db, async client => {
    await bindSystemRole(client, { type: 'user', id: bob.id }, 'DocEditor', { kind: 'organization', nodeId: branchA.id, reach: 'descendants' })
  })

  // Bob tries to move BranchB under BranchA (which would silently grant Bob DocEditor on BranchB!) -> MUST BE 403!
  const escalateMove = await app.inject({
    method: 'PATCH',
    url: `${ORG_PATH}/nodes/${branchB.id}`,
    headers: { cookie: bobCookie },
    payload: { parentId: branchA.id },
  })
  assert.equal(escalateMove.statusCode, 403, 'Org move under descendants-bound branch without org-binding.write must be blocked')
})
