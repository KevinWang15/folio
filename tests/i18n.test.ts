import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { IntlMessageFormat } from 'intl-messageformat'
import ts from 'typescript'
import { ERROR_CODES, defaultMessageFor, type ErrorCode } from '#shared/errors.ts'
import { isLanguagePreference, resolveLocale } from '#shared/locale.ts'
import { getLocale, localizeError, msg, setLanguage } from '../frontend/i18n/messages.ts'
import zh from '../frontend/i18n/zh-CN.ts'
import ja from '../frontend/i18n/ja.ts'

test('explicit preferences and ordered language negotiation', () => {
  assert.equal(resolveLocale('ja', ['en-US']), 'ja')
  assert.equal(resolveLocale('system', ['fr-FR', 'zh-Hans-SG', 'ja-JP']), 'zh-CN')
  assert.equal(resolveLocale('system', ['zh-TW']), 'zh-CN')
  assert.equal(resolveLocale('system', ['bad_tag', 'ja-JP', 'en']), 'ja')
  assert.equal(resolveLocale('system', ['en-GB', 'ja']), 'en')
  assert.equal(resolveLocale('system', ['de']), 'en')
  assert.equal(resolveLocale('system', []), 'en')
  for (const value of ['fr', '__proto__', null, 1]) assert.equal(isLanguagePreference(value), false)
})

test('switching locale replaces formatters, preserves interpolated text and falls back to English', async () => {
  const title = '作戦 {count} <b> 😀'
  const count = (n: number) => msg('{count, plural, one {# word} other {# words}}', { count: n })
  const code = 'invalidCredentials'
  const error = defaultMessageFor(code)
  assert.equal(count(1), '1 word')
  assert.equal(count(2), '2 words')
  await setLanguage('zh-CN', [])
  assert.equal(count(2), '2 词')
  assert.equal(msg('Share “{title}”', { title }), '共享“' + title + '”')
  assert.equal(localizeError({ code, error }), '用户名或密码错误。')
  assert.equal(localizeError({ code, error: 'Specific detail' }), 'Specific detail')
  assert.equal(msg('New English message'), 'New English message')
  await setLanguage('system', ['ja-JP'])
  assert.equal(count(1), '1 語')
  assert.equal(msg('Share “{title}”', { title }), '「' + title + '」を共有')
  await Promise.all([setLanguage('zh-CN', []), setLanguage('en', [])])
  assert.equal(getLocale(), 'en')
  assert.equal(count(2), '2 words')
})

// Literal ids make the catalogs mechanically checkable without a separate manifest.
function usedMessages() {
  const messages = new Set(Object.keys(ERROR_CODES).map(code => defaultMessageFor(code as ErrorCode)))
  for (const path of readdirSync('frontend', { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path)) continue
    const file = ts.createSourceFile(path, readFileSync(join('frontend', path), 'utf8'), ts.ScriptTarget.Latest)
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'msg') {
        const [id, values] = node.arguments
        assert.ok(ts.isStringLiteral(id), path + ' needs a literal message id')
        assert.equal(id.text.trim(), id.text, path + ' should keep layout spacing outside the message')
        messages.add(id.text)
        const supplied = values && ts.isObjectLiteralExpression(values)
          ? values.properties.map(p => p.name?.getText(file)).sort() : []
        assert.deepEqual(supplied, parameters(id.text, 'en'), path + ' ' + id.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return [...messages].sort()
}

function parameters(pattern: string, locale: string) {
  if (!pattern.includes('{')) return []
  const ast = new IntlMessageFormat(pattern, locale, undefined, { ignoreTag: true }).getAst()
  const names = new Set<string>()
  function walk(elements: typeof ast) {
    for (const node of elements) {
      if (node.type !== 0 && 'value' in node) names.add(node.value)
      if ('options' in node) for (const option of Object.values(node.options)) walk(option.value)
    }
  }
  walk(ast)
  return [...names].sort()
}

test('every UI message has both translations with the same ICU arguments and no stale keys', () => {
  const ids = usedMessages()
  for (const [locale, catalog] of Object.entries({ 'zh-CN': zh, ja })) {
    assert.deepEqual(Object.keys(catalog).sort(), ids)
    for (const [id, translation] of Object.entries(catalog)) {
      assert.ok(translation.trim(), id)
      assert.deepEqual(parameters(translation, locale), parameters(id, 'en'), locale + ' ' + id)
    }
  }
})
