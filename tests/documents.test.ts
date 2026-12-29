import assert from 'node:assert/strict'
import test from 'node:test'
import { permission } from '#shared/capabilities.ts'
import {
  DOCS_PATH,
  TEMPLATES_PATH,
  docContentPath,
  docPath,
  docPublishPath,
  type DocumentDetail,
} from '#shared/documents.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { createTestHarness, documentFixture, json, privateSpace } from './helpers.ts'

test('document reach is consistent for direct reads, Shared with Me, search, exclusions and moves', async t => {
  const { reader, read, send, page, bind, unbind, root, child, leaf, other, home } = await documentFixture(t)
  const status = (id: string) => read(docPath(id), reader.cookie).then(r => r.statusCode)
  for (const [reach, expected] of [
    ['self', [200, 404, 404]], ['children', [404, 200, 404]],
    ['descendants', [404, 200, 200]], ['subtree', [200, 200, 200]],
  ] as const) {
    const id = await bind(reach)
    assert.deepEqual(await Promise.all([root, child, leaf].map(status)), expected)
    const shared = await home('shared')
    assert.equal(shared.length, expected.filter(n => n === 200).length)
    if (expected[1] === 200) assert.equal(shared.find(p => p.id === child)?.parentId, expected[0] === 200 ? root : null)
    if (expected[2] === 200) assert.equal(shared.find(p => p.id === leaf)?.parentId, child)
    const { hits } = json<SearchResults>(await read(searchPath({ q: 'Mistletoe' }), reader.cookie))
    assert.equal(hits.length > 0, expected[2] === 200)
    await unbind(id)
  }
  await bind('subtree', [child])
  assert.equal(await status(leaf), 404)
  assert.equal(await status(await page('Fresh', root)), 200)
  const move = (id: string, targetParentId: string | null, confirmAccessChange = false) =>
    send(docPath(id) + '/move', { targetParentId, confirmAccessChange })
  assert.equal(json<{ code: string }>(await move(other, root), 409).code, 'moveConfirmationRequired')
  assert.equal(await status(other), 404)
  json(await move(other, root, true))
  assert.equal(await status(other), 200)
  json(await move(other, null))
  assert.equal(await status(other), 404)
})

test('a page cannot move under its own descendant', async t => {
  const { send, root, leaf } = await documentFixture(t)
  assert.equal((await send(docPath(root) + '/move', { targetParentId: leaf })).statusCode, 400)
})

test('creation needs read access to the new page and rolls back inaccessible pages, versions and duplicates', async t => {
  const { reader, db, send, read, bind, unbind, grant, role, root, child, spaceId, bindSpace, tree } = await documentFixture(t)
  await bindSpace('SpaceEditor')
  const space = async () => json<SpaceSummary>(await read(spacePath(spaceId), reader.cookie))
  const create = (parentId?: string) => send(DOCS_PATH, { spaceId, parentId, title: 'New page' }, reader.cookie)
  assert.equal((await space()).canCreateDoc, false)
  assert.equal((await space()).canReceiveDoc, true)
  for (let i = 0; i < 2; i++) assert.equal((await create()).statusCode, 403)
  const exact = await bind('self')
  assert.equal((await tree())[0]!.capabilities.canCreateChild, false)
  assert.equal((await create(root)).statusCode, 403)
  assert.equal((await send(docPath(root) + '/duplicate', {}, reader.cookie)).statusCode, 403)
  assert.equal((await db.query('SELECT id FROM documents WHERE owner_id = $1', [reader.id])).rowCount, 0)
  assert.equal((await db.query('SELECT id FROM document_versions WHERE created_by = $1', [reader.id])).rowCount, 0)

  await unbind(exact)
  await bind('subtree', [child])
  assert.equal((await space()).canCreateDoc, false)
  const [branch] = await tree()
  assert.equal(branch!.capabilities.canCreateChild, true)
  assert.equal(branch!.capabilities.canDuplicate, false)
  assert.equal((await create(child)).statusCode, 404)
  const created = json<DocumentDetail>(await create(root), 201)
  assert.equal(created.parentId, root)
  assert.equal(created.capabilities.canWrite, false)
  assert.equal((await read(docPath(created.id), reader.cookie)).statusCode, 200)
  assert.equal((await tree())[0]!.children[0]!.capabilities.canDuplicate, true)

  await grant(await role('Read own pages', [permission('doc.read', 'ownerIsPrincipal')]), { kind: 'space', spaceId })
  assert.equal((await space()).canCreateDoc, true)
  assert.equal((await create()).statusCode, 201)
  assert.equal((await read(docPath(child), reader.cookie)).statusCode, 404)
})

test('delegation checks the branch, preserves independent grants and isolates scope exclusions', async t => {
  const { send, read, bind, unbind, reader, root, child, leaf, other } = await documentFixture(t)
  const direct = await bind('self')
  const branch = await bind('subtree', [leaf])
  assert.equal((await send(docPublishPath(root), {}, reader.cookie)).statusCode, 403)
  assert.equal((await send(docPublishPath(root), { reach: 'subtree', excludedIds: [other] })).statusCode, 400)
  assert.equal((await read(docPath(child), reader.cookie)).statusCode, 200)
  assert.equal((await read(docPath(leaf), reader.cookie)).statusCode, 404)
  await unbind(branch)
  assert.equal((await read(docPath(root), reader.cookie)).statusCode, 200)
  assert.equal((await read(docPath(child), reader.cookie)).statusCode, 404)
  await unbind(direct)
})

test('breadcrumbs leave out parents the reader cannot see', async t => {
  const { read, bind, reader, child } = await documentFixture(t)
  await bind('children', [], 'DocCommenter')
  assert.deepEqual(json<DocumentDetail>(await read(docPath(child), reader.cookie)).breadcrumbs, [])
})

test('a content save made against an older epoch conflicts', async t => {
  const { harness, owner, read, root } = await documentFixture(t)
  const { yjsEpoch } = json<DocumentDetail>(await read(docPath(root), owner.cookie))
  const save = (payload: object) => harness.folio.app.inject({ method: 'PUT', url: docContentPath(root), headers: { cookie: owner.cookie }, payload })
  json(await save({ markdown: 'api updated' }))
  assert.equal((await save({ markdown: 'stale overwrite', yjsEpoch })).statusCode, 409)
})

test('adding a template to a space needs space.write there', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const admin = await harness.user('admin', { admin: true })
  const bob = await harness.user('bob')
  const space = await privateSpace(harness.folio.app, admin.cookie, '中文空间')
  const injected = await harness.folio.app.inject({
    method: 'POST', url: TEMPLATES_PATH, headers: { cookie: bob.cookie }, payload: { title: 'Injected', markdown: 'hi', spaceId: space.id },
  })
  assert.equal(injected.statusCode, 403)
})
