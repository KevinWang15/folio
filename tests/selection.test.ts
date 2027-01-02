import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compile } from 'sass'

const STYLES = fileURLToPath(new URL('../frontend/styles/', import.meta.url))

interface Rule { layers: string[]; selectors: string[]; declarations: Map<string, string> }

/** The style rules of compiled CSS, each with the at-rules (such as `@layer`) it sits in. */
function styleRules(css: string): Rule[] {
  const rules: Rule[] = []
  const open: string[] = []
  let text = ''
  for (const char of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (char === '{') {
      // A statement such as `@layer a, b;` can come before the block's own prelude.
      open.push(text.slice(text.lastIndexOf(';') + 1).trim())
      text = ''
    } else if (char === '}') {
      const prelude = open.pop()!
      if (!prelude.startsWith('@')) {
        const declarations = new Map<string, string>()
        for (const declaration of text.split(';')) {
          const at = declaration.indexOf(':')
          if (at > 0) declarations.set(declaration.slice(0, at).trim(), declaration.slice(at + 1).trim())
        }
        // The list's commas, not those in :is(…) and the like.
        const selectors = prelude.split(/,(?![^(]*\))/).map(s => s.trim().replace(/\s+/g, ' ').replace(/["']/g, ''))
        rules.push({ layers: [...open], selectors, declarations })
      }
      text = ''
    } else {
      text += char
    }
  }
  return rules
}

test('the app is unselectable but for content, in one place', async t => {
  const rules = styleRules(compile(STYLES + 'index.scss').css)
  const selecting = rules.filter(rule => rule.declarations.has('user-select'))
  const ruleFor = (selector: string) => selecting.find(rule => rule.selectors.includes(selector))

  const expect = (selector: string, value: 'none' | 'text') => {
    const rule = ruleFor(selector)
    assert.ok(rule, `no user-select rule for ${selector}`)
    assert.equal(rule.declarations.get('user-select'), value, selector)
    // Safari reads only the prefixed property.
    assert.equal(rule.declarations.get('-webkit-user-select'), value, selector)
    assert.equal(rule.declarations.get('-webkit-touch-callout'), value === 'none' ? 'none' : 'default', selector)
    assert.deepEqual(rule.layers, ['@layer fl-base'], `${selector} is in the base layer, below plugins' styles`)
  }

  await t.test('the frame, with dialogs, is unselectable, with no callout on a long press', () => {
    expect('body', 'none')
    expect('dialog', 'none')
  })

  await t.test('what people read, write or copy opts back in', () => {
    for (const selector of [
      'input', 'textarea', '[contenteditable]:not([contenteditable=false])',
      '.ProseMirror', '.fl-md', '.fl-reader__article', '.fl-diff', '.fl-help__article', '.fl-ai-bubble',
      'code', 'pre', '.fl-selectable',
    ]) expect(selector, 'text')
  })

  await t.test('controls inside content stay unselectable', () => {
    for (const selector of [':is(button, .fl-btn)', ':is(button, .fl-btn) *', '.fl-diff__ln', '.fl-help-code__bar']) expect(selector, 'none')
  })

  await t.test('no other stylesheet sets selection', () => {
    // styles/window.scss loads with the desktop app's title bar, without this stylesheet, and keeps its own.
    const elsewhere = readdirSync(STYLES)
      .filter(file => file.endsWith('.scss') && file !== '_selection.scss' && file !== 'window.scss')
      .filter(file => /user-select|touch-callout/.test(readFileSync(STYLES + file, 'utf8')))
    assert.deepEqual(elsewhere, [])
    assert.equal(selecting.length, 3, 'the frame, content, and controls inside content')
  })
})
