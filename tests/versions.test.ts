import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DOCS_PATH,
  docContentPath,
  docVersionDiffPath,
  docVersionPath,
  docVersionsPath,
  type DocumentDetail,
  type DocumentVersionSummary,
  type VersionDiffResponse,
} from '#shared/documents.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { createTestHarness, json } from './helpers.ts'

test('saves can take a snapshot, versions can be named, compared and restored', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('linus')
  const headers = { cookie }
  const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers, payload: { spaceId: space.id, title: 'Quantum Architecture RFC', markdown: '# Quantum\n\nInitial draft.' },
  }), 201)
  json(await app.inject({
    method: 'PUT', url: docContentPath(page.id), headers,
    payload: { markdown: '# Quantum\n\nUpdated consensus algorithm.', createSnapshot: true, changeSummary: 'Add consensus' },
  }))
  const named = json<DocumentVersionSummary>(await app.inject({ method: 'POST', url: docVersionsPath(page.id), headers, payload: { label: 'v2.0 Frozen Spec' } }), 201)
  assert.equal(named.isNamed, true)
  const { versions } = json<{ versions: DocumentVersionSummary[] }>(await app.inject({ url: docVersionsPath(page.id), headers }))
  assert.equal(versions.length, 3)
  const oldest = versions.at(-1)!
  const diff = json<VersionDiffResponse>(await app.inject({ url: `${docVersionDiffPath(page.id)}?from=${oldest.id}&to=${versions[0]!.id}`, headers }))
  assert.deepEqual([diff.additions, diff.deletions], [1, 1])
  json(await app.inject({ method: 'POST', url: docVersionPath(page.id, oldest.id) + '/restore', headers }))
})
