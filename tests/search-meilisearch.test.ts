import assert from 'node:assert/strict'
import test from 'node:test'
import { BINDINGS_PATH, ROLES_PATH, type RoleView } from '#shared/access.ts'
import { DOCS_PATH, type DocumentDetail } from '#shared/documents.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { bindSystemRole } from '../backend/access/roles.ts'
import { createTestHarness, json, privateSpace } from './helpers.ts'

test('Meilisearch finds only what the searcher may read, with no exception for owners', async t => {
  const harness = await createTestHarness({ meilisearch: true })
  t.after(() => harness.close())
  const { db, folio: { app, sync } } = harness
  const ada = await harness.user('ada', { admin: true })
  const alice = await harness.user('alice')
  const bob = await harness.user('bob')
  const space = await privateSpace(app, ada.cookie, 'Secret Lab Wiki')
  await bindSystemRole(db, { type: 'user', id: alice.id }, 'SpaceEditor', { kind: 'space', spaceId: space.id })
  await bindSystemRole(db, { type: 'user', id: alice.id }, 'DocEditor', { kind: 'space', spaceId: space.id })
  const create = async (cookie: string, title: string) => json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie }, payload: { spaceId: space.id, title, markdown: 'Confidential blueprint alpha-99' },
  }), 201).id
  const own = await create(alice.cookie, 'TopSecret Launch Codes')
  const others = await create(ada.cookie, 'TopSecret Ada Private')
  await sync.reindexAll()
  const hits = async (cookie: string) =>
    json<SearchResults>(await app.inject({ url: searchPath({ q: 'TopSecret' }), headers: { cookie } })).hits.map(h => h.id).sort()

  assert.deepEqual(await hits(alice.cookie), [own, others].sort())
  assert.deepEqual(await hits(bob.cookie), [])
  await db.query('DELETE FROM bindings WHERE user_id = $1', [alice.id])
  assert.deepEqual(await hits(alice.cookie), [], 'the owner without bindings finds nothing')

  const ownPages = json<RoleView>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: ada.cookie },
    payload: { name: 'OwnDocReader', permissions: [{ capability: 'doc.read', conditions: [{ type: 'ownerIsPrincipal' }] }] },
  }), 201)
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: ada.cookie },
    payload: { subject: { type: 'user', id: alice.id }, roleId: ownPages.id, scope: { kind: 'space', spaceId: space.id } },
  }), 201)
  assert.deepEqual(await hits(alice.cookie), [own], 'an ownerIsPrincipal grant finds her own page and not Ada\'s beside it')
})
