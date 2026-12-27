import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { sharingRole } from '../backend/access/policy.ts'

// Use Folio's JSX loader to test rendered controls without a browser or network.
test('sharing controls and version previews reflect the selected grant', async t => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())

  const { SharingPermission } = await vite.ssrLoadModule('/frontend/editor/ShareModal.tsx')
  for (const value of ['viewer', 'reviewer', 'commenter', 'editor'] as const) {
    const html = renderToStaticMarkup(createElement(SharingPermission, { value, onChange: () => {} }))
    assert.match(html, /files/)
    const review = sharingRole(value).permissions.some(p => p.capability === 'doc.review')
    assert.equal(html.includes('discussion'), review)
    assert.equal(html.includes('version history'), review)
  }

  const { VersionPreview } = await vite.ssrLoadModule('/frontend/editor/VersionHistoryDrawer.tsx')
  const file = '/api/attachments/0df26b4a-8a2d-437a-ab76-8499d2e9ef76'
  const markdown = `![Photo](${file}) [File](${file}?download=1#part) [Source](https://example.org/)`
  const render = (shareRef?: string) => renderToStaticMarkup(createElement(VersionPreview, { markdown, shareRef }))
  const preview = render('active-link')
  assert.ok(preview.includes(`src="${file}?shareRef=active-link"`))
  assert.ok(preview.includes(`href="${file}?download=1&amp;shareRef=active-link#part"`))
  assert.ok(preview.includes('href="https://example.org/"'))
  assert.ok(render().includes(`src="${file}"`))
  assert.doesNotMatch(render(), /shareRef/)
})
