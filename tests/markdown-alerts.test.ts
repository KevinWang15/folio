import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { frontendServer } from './frontend.ts'

test('GitHub alerts render as titled callouts and plain quotes stay quotes', async t => {
  const vite = await frontendServer(t)
  const { MarkdownText } = await vite.ssrLoadModule('/frontend/ui/MarkdownText.tsx')
  const render = (content: string) => renderToStaticMarkup(createElement(MarkdownText, { content }))

  const tip = render('> [!TIP]\n> Press **Ctrl+K** to search.')
  assert.match(tip, /class="fl-md__alert fl-md__alert--tip"/)
  assert.match(tip, /<strong class="fl-md__alert-title">Tip<\/strong>/)
  assert.match(tip, /Press <strong>Ctrl\+K<\/strong> to search\./)
  assert.doesNotMatch(tip, /\[!TIP\]/)

  const warning = render('> [!warning]\n> Back up first.\n>\n> Then migrate.')
  assert.match(warning, /fl-md__alert--warning/)
  assert.equal(warning.match(/<p class="fl-md__p">/g)?.length, 2)

  const quote = render('> Just a quote [!TIP]')
  assert.match(quote, /<blockquote class="fl-md__quote">/)
  assert.match(quote, /\[!TIP\]/)
})
