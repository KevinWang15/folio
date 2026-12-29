import assert from 'node:assert/strict'
import test from 'node:test'
import { AUDIT_PATH, type AuditLogResponse } from '#shared/audit.ts'
import { DOCS_PATH, docSharesPath, type DocumentDetail } from '#shared/documents.ts'
import { IMPERSONATION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH } from '#shared/tokens.ts'
import { createTestHarness, json } from './helpers.ts'

test('the audit log records sign-ins, impersonation, sharing and tokens, and needs audit.read', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const alice = await harness.user('alice')
  const asAlice = { cookie: alice.cookie }
  json(await app.inject({ method: 'POST', url: TOKENS_PATH, headers: asAlice, payload: { name: 'Automation', permissions: { docs: 'read' } } }), 201)
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: asAlice }))
  const page = json<DocumentDetail>(await app.inject({ method: 'POST', url: DOCS_PATH, headers: asAlice, payload: { spaceId: personal.id, title: 'Notes' } }), 201)
  json(await app.inject({ method: 'POST', url: docSharesPath(page.id), headers: asAlice, payload: { role: 'viewer', accessScope: 'anyone' } }), 201)
  json(await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: admin.cookie }, payload: { userId: alice.id } }))
  json(await app.inject({ method: 'DELETE', url: IMPERSONATION_PATH, headers: { cookie: admin.cookie } }))

  assert.equal((await app.inject({ url: AUDIT_PATH, headers: asAlice })).statusCode, 403)
  const { entries } = json<AuditLogResponse>(await app.inject({ url: `${AUDIT_PATH}?limit=50`, headers: { cookie: admin.cookie } }))
  const actions = new Set(entries.map(e => e.action))
  for (const action of ['auth.login', 'auth.impersonate_start', 'document.share_create', 'token.create'] as const) assert.ok(actions.has(action), action)
})

test('a malformed audit cursor is invalid input', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const admin = await harness.user('admin', { admin: true })
  const response = await harness.folio.app.inject({ url: `${AUDIT_PATH}?cursor=not-a-date|not-a-uuid`, headers: { cookie: admin.cookie } })
  assert.equal(response.statusCode, 400)
})
