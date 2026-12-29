import assert from 'node:assert/strict'
import test from 'node:test'
import {
  docCommentsPath,
  docInvitationsPath,
  docPath,
  docVersionsPath,
  invitationAcceptPath,
  invitationPath,
  type DocumentDetail,
  type DocumentInvitation,
} from '#shared/documents.ts'
import { documentFixture, json } from './helpers.ts'

test('viewer invitations grant the saved page only and lists disclose only readable parents', async t => {
  const { reader, root, child, read, send, bindSpace, home, tree } = await documentFixture(t)
  const invitation = json<DocumentInvitation>(await send(docInvitationsPath(child), { email: reader.email, role: 'viewer' }), 201)
  json(await send(invitationAcceptPath(invitation.id), {}, reader.cookie))
  const detail = json<DocumentDetail>(await read(docPath(child), reader.cookie))
  assert.equal(detail.capabilities.canReview, false)
  assert.equal(detail.parentId, null)
  for (const url of [docVersionsPath(child), docCommentsPath(child)]) {
    assert.equal((await read(url, reader.cookie)).statusCode, 403)
  }
  assert.equal((await tree())[0]!.parentId, null)
  for (const view of ['shared', 'all', 'recent']) {
    assert.equal((await home(view)).find(p => p.id === child)?.parentId, null)
  }
  await bindSpace('DocViewer')
  const shared = await home('shared')
  assert.equal(shared.length, 1)
  assert.equal(shared[0]!.parentId, root, 'a readable parent outside Shared with Me still counts')
})

test('email invites bind only after intended recipient accepts and recheck the sender’s authority', async t => {
  const { owner, reader, db, inbox, read, send, remove, root, child, leaf } = await documentFixture(t)
  const invite = async (id: string) =>
    json<DocumentInvitation>(await send(docInvitationsPath(id), { role: 'commenter', email: reader.email, reach: 'subtree' }), 201).id
  const first = await invite(root)
  assert.match(inbox[0]!, /invitations#/)
  assert.equal((await read(docPath(root), reader.cookie)).statusCode, 404)
  assert.equal((await send(invitationAcceptPath(first), {}, owner.cookie)).statusCode, 404)
  assert.equal((await remove(invitationPath(first))).statusCode, 204)
  assert.equal((await send(invitationAcceptPath(first), {}, reader.cookie)).statusCode, 404)
  const current = await invite(child)
  const accept = () => send(invitationAcceptPath(current), {}, reader.cookie)
  assert.equal((await accept()).statusCode, 200)
  assert.equal((await accept()).statusCode, 404)
  assert.equal(json<DocumentDetail>(await read(docPath(leaf), reader.cookie)).capabilities.canComment, true)
  assert.equal((await read(docPath(root), reader.cookie)).statusCode, 404)
  const stale = await invite(root)
  // Olive loses her own space roles before Robin accepts.
  await db.query('DELETE FROM bindings WHERE user_id = $1 AND space_id IS NOT NULL', [owner.id])
  assert.equal((await send(invitationAcceptPath(stale), {}, reader.cookie)).statusCode, 403)
  assert.equal((await read(docPath(root), reader.cookie)).statusCode, 404)
})
