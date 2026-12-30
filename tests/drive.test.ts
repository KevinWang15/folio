import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DOCS_PATH,
  FAVORITES_PATH,
  SIDEBAR_PINS_PATH,
  docPath,
  docPublishPath,
  docSharesPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
  type DocumentTreeNode,
  type SidebarPin,
} from '#shared/documents.ts'
import { MANAGED_DOCUMENTS_PATH, type DriveResult, type ManagedDocument } from '#shared/drive.ts'
import { documentFixture, json } from './helpers.ts'

test('Permissions reports active reach without granting authority, exposing inherited identities or counting exclusions', async t => {
  const { owner, reader, bind, bindSpace, unbind, read, send, remove, root, child, leaf, other } = await documentFixture(t)
  const overview = async (cookie = owner.cookie) => {
    const response = await read(MANAGED_DOCUMENTS_PATH, cookie)
    assert.equal(response.headers['cache-control'], 'no-store')
    return json<{ documents: ManagedDocument[] }>(response).documents
  }
  assert.equal((await read(MANAGED_DOCUMENTS_PATH)).statusCode, 401)
  assert.equal((await overview()).length, 4)
  await bind('subtree', [leaf])
  assert.deepEqual(await overview(reader.cookie), [])
  const { link } = json<CreatedShareLinkResponse>(await send(docSharesPath(root), {
    role: 'viewer', accessScope: 'anyone', password: 'sample-link-password', reach: 'subtree', excludedIds: [leaf],
  }), 201)
  const publication = json<{ id: string }>(await send(docPublishPath(root), { reach: 'subtree', excludedIds: [leaf] }))
  const rows = await overview()
  const first = rows.find(d => d.id === root)!
  assert.deepEqual(first.collaborators, [{ name: 'robin', username: 'robin' }])
  assert.equal(first.workspace, false)
  assert.equal(first.coversSubtree, true)
  assert.equal(first.protectedLinks, 1)
  assert.deepEqual(first.directLinks, [link.id])
  assert.deepEqual(first.directPublications, [publication.id])
  const second = rows.find(d => d.id === child)!
  assert.equal(second.inherited, true)
  assert.deepEqual(second.managedSources, [root])
  assert.equal(second.published, true)
  assert.equal(second.links, 1)
  assert.deepEqual(second.directLinks, [])
  assert.deepEqual(second.directPublications, [])
  assert.deepEqual(second.collaborators, [])
  for (const row of rows.filter(d => d.id === leaf || d.id === other)) {
    assert.equal(row.inherited || row.published || row.workspace, false)
    assert.equal(row.links, 0)
    assert.deepEqual(row.collaborators, [])
  }
  await bind('children', [], 'DocManager')
  const limited = await overview(reader.cookie)
  assert.deepEqual(limited.map(d => d.id), [child])
  assert.equal(JSON.stringify(limited).includes(link.id), false)
  assert.deepEqual(limited[0]!.managedSources, [])
  assert.equal((await remove(docSharesPath(root) + '/' + link.id)).statusCode, 204)
  await unbind(publication.id)
  assert.equal((await overview()).some(d => d.published || d.links), false)
  await bindSpace('DocViewer')
  assert.ok((await overview()).every(d => d.workspace))
  assert.equal((await remove(docPath(other))).statusCode, 204)
  assert.equal((await overview()).length, 3)
})

test('Drive filters before pagination, orders favorites, and leaves trashed pages out of favorites', async t => {
  const { owner, reader, bind, read, put, remove, root, child, leaf, other } = await documentFixture(t)
  const list = async (query: string, cookie = owner.cookie) => json<DriveResult>(await read(DOCS_PATH + '?' + query, cookie))
  assert.equal((await list('limit=2&sort=title')).hasMore, true)
  const last = await list('limit=2&offset=2&sort=title')
  assert.equal(last.hasMore, false)
  assert.deepEqual(last.documents.map(d => d.id), [leaf, other])
  assert.equal((await list('q=OLIVE&owner=mine')).documents.length, 4)
  assert.equal((await list('owner=others')).documents.length, 0)
  assert.equal((await list('q=%25')).documents.length, 0)
  for (const limit of ['0', '81', '10000', '2.5', 'ten']) {
    const refused = await read(DOCS_PATH + '?limit=' + limit, owner.cookie)
    assert.equal(refused.statusCode, 400)
    assert.equal(refused.json().error, 'limit must be a whole number from 1 to 80.')
  }
  await bind('children', [], 'DocViewer')
  assert.equal((await list('q=Fieldwork', reader.cookie)).documents.length, 0)
  const shared = (await list('view=shared', reader.cookie)).documents[0]!
  assert.equal(shared.parentTitle, null)
  assert.equal(shared.capabilities.canDelete, false)
  assert.equal(shared.accessSource, 'parent')
  assert.equal((await put(FAVORITES_PATH + '/doc/' + child)).statusCode, 204)
  const saved = (await list('view=favorites')).documents
  assert.deepEqual(saved.map(d => d.id), [child])
  assert.ok(saved[0]!.favoritedAt)
  assert.equal((await remove(docPath(root))).statusCode, 204)
  assert.deepEqual((await list('view=favorites')).documents, [])
})

test('Home counts follow the same search and grants as each Drive list, independent of pagination', async t => {
  const { owner, reader, bind, unbind, read, send, put, remove, child, leaf, other } = await documentFixture(t)
  const list = async (query: string, cookie = reader.cookie) => json<DriveResult>(await read(DOCS_PATH + '?' + query, cookie))
  const owned = await list('counts=home&owner=mine&limit=1&offset=2', owner.cookie)
  assert.equal(owned.documents.length, 1)
  assert.equal(owned.hasMore, true)
  assert.deepEqual(owned.homeCounts, { recent: 4, owned: 4, shared: 0, favorites: 0 })
  assert.equal((await list('view=recent')).homeCounts, undefined)

  const branch = await bind('descendants', [leaf], 'DocViewer')
  json(await send(docPublishPath(other), { reach: 'self' }))
  const zero = { recent: 0, owned: 0, shared: 0, favorites: 0 }
  const inherited = { ...zero, recent: 1, shared: 1 }
  const empty = await list('counts=home&owner=mine')
  assert.deepEqual(empty.documents, [])
  assert.deepEqual(empty.homeCounts, inherited)
  // Hidden parent, excluded descendant, public-only grant, literal wildcard.
  for (const q of ['Fieldwork', 'Mistletoe', 'Spare', '%25']) {
    assert.deepEqual((await list('counts=home&q=' + q)).homeCounts, zero)
  }
  assert.deepEqual((await list('counts=home&q=OLIVE')).homeCounts, inherited)
  assert.equal((await put(FAVORITES_PATH + '/doc/' + child, reader.cookie)).statusCode, 204)
  const starred = { ...inherited, favorites: 1 }
  for (const view of ['recent', 'shared', 'favorites'] as const) {
    const result = await list('counts=home&q=hedge&view=' + view)
    assert.deepEqual(result.homeCounts, starred)
    assert.deepEqual(result.documents.map(d => d.id), [child])
    assert.equal((await list('view=' + view)).documents.length, result.homeCounts![view])
  }
  assert.equal((await remove(docPath(child))).statusCode, 204)
  assert.deepEqual((await list('counts=home')).homeCounts, zero)
  json(await send(docPath(child) + '/restore', {}))
  assert.deepEqual((await list('counts=home')).homeCounts, starred)
  await unbind(branch)
  assert.deepEqual((await list('counts=home')).homeCounts, zero)
  assert.equal((await read(DOCS_PATH + '?view=trash&counts=home', reader.cookie)).statusCode, 400)
})

test('tree, drive and editor agree on document actions, hidden parents and personal favorites', async t => {
  const { owner, reader, bind, unbind, read, send, patch, put, tree, root, child } = await documentFixture(t)
  const binding = await bind('children', [], 'DocViewer')
  const [viewer] = await tree()
  assert.equal(viewer!.id, child)
  assert.equal(viewer!.parentId, null)
  assert.equal(viewer!.isFavorite, false)
  assert.deepEqual(viewer!.capabilities, {
    canWrite: false, canDelete: false, canShare: false, canManageAccess: false, canCreateChild: false, canDuplicate: false,
  })
  const agrees = async (node: DocumentTreeNode, cookie: string) => {
    const detail = json<DocumentDetail>(await read(docPath(node.id), cookie))
    const item = json<DriveResult>(await read(DOCS_PATH + '?view=recent', cookie)).documents.find(d => d.id === node.id)
    assert.ok(item)
    for (const source of [item, detail]) {
      assert.equal(source.parentId, node.parentId)
      assert.equal(source.title, node.title)
      assert.equal(source.isFavorite, node.isFavorite)
      for (const key of Object.keys(node.capabilities) as (keyof typeof node.capabilities)[]) {
        assert.equal(source.capabilities[key], node.capabilities[key], key)
      }
    }
  }
  assert.equal((await put(FAVORITES_PATH + '/doc/' + child, reader.cookie)).statusCode, 204)
  const [saved] = await tree()
  assert.equal(saved!.isFavorite, true)
  await agrees(saved!, reader.cookie)
  const original = (await tree(owner.cookie)).find(d => d.id === root)!.children[0]!
  assert.equal(original.isFavorite, false)
  assert.equal(original.capabilities.canWrite, true)
  assert.equal(original.capabilities.canManageAccess, true)
  await agrees(original, owner.cookie)
  const rename = (cookie: string) => patch(docPath(child), { title: 'Updated field notes' }, cookie)
  assert.equal((await rename(reader.cookie)).statusCode, 403)
  assert.equal((await send(docPath(child) + '/move', { targetParentId: null, confirmAccessChange: true }, reader.cookie)).statusCode, 403)
  json(await rename(owner.cookie))
  assert.equal((await tree())[0]!.title, 'Updated field notes')
  await unbind(binding)
  assert.deepEqual(await tree(), [])
  assert.equal(json<DriveResult>(await read(DOCS_PATH + '?view=favorites', reader.cookie)).documents.length, 0)
})

test('sidebar pins are personal, independent of favorites, and filtered after revocation or trash', async t => {
  const { root, child, read, put, remove, bind, unbind, reader, owner, home } = await documentFixture(t)
  const pin = (id: string) => put(SIDEBAR_PINS_PATH + '/' + id, reader.cookie)
  const pins = async (cookie = reader.cookie) => json<{ pins: SidebarPin[] }>(await read(SIDEBAR_PINS_PATH, cookie)).pins
  assert.equal((await read(SIDEBAR_PINS_PATH)).statusCode, 401)
  assert.equal((await pin(root)).statusCode, 404)
  const grant = await bind('self')
  assert.equal((await pin(child)).statusCode, 404)
  assert.equal((await pin(root)).statusCode, 204)
  assert.equal((await pin(root)).statusCode, 204)
  assert.deepEqual(await pins(), [{ id: root, title: 'Fieldwork' }])
  assert.deepEqual(await pins(owner.cookie), [])
  assert.deepEqual(await home('favorites'), [])
  await unbind(grant)
  assert.deepEqual(await pins(), [])
  await bind('self')
  assert.equal((await pins()).length, 1)
  assert.equal((await remove(docPath(root))).statusCode, 204)
  assert.deepEqual(await pins(), [])
  assert.equal((await remove(SIDEBAR_PINS_PATH + '/' + root, reader.cookie)).statusCode, 204)
})
