import assert from 'node:assert/strict'
import test from 'node:test'
import { literalSearch, mentionedPeople, presentationSlides, translationParts } from '../frontend/editor/documentTools.ts'

test('slide boundaries exclude nested headings, code, and adjacent empty sections', () => {
  const slides = presentationSlides('## Start\n\n### Detail\n\n> ## In a quote\n\n~~~\n## In code\n~~~\n\n---\n\n# End\n\n---\n')
  assert.deepEqual(slides.map(slide => slide.map(block => block.type)), [
    ['heading', 'heading', 'blockquote', 'code'], ['heading'],
  ])
  assert.deepEqual(presentationSlides(''), [[]])
})

test('translation keeps all content and whole blocks even when one block exceeds the request target', () => {
  const code = '~~~txt\none\n\ntwo\n~~~'
  const text = '# Instructions\n\n' + code + '\n\nPlease read [this][ref].\n\n[ref]: https://example.org/'
  const parts = translationParts(text, 14)
  assert.ok(parts.length > 1)
  assert.ok(parts.some(part => part.includes(code)))
  assert.equal(parts.join(''), text)
})

test('mention summaries combine handle variants and count document and discussion activity separately', () => {
  assert.deepEqual(mentionedPeople(['Ada', 'ADA'], [{ messages: [{ mentions: ['ada', 'Lin'] }, { mentions: ['lin'] }] }]), [
    { handle: 'Ada', body: 2, messages: 1 },
    { handle: 'Lin', body: 0, messages: 2 },
  ])
})

test('case insensitive find and replace preserves original offsets and treats regex punctuation literally', () => {
  assert.deepEqual(literalSearch('A.*', false)('İ a.* A.*', 2), [{ from: 4, to: 7 }, { from: 8, to: 11 }])
  assert.deepEqual(literalSearch('A.*', true)('a.* A.*'), [{ from: 4, to: 7 }])
  assert.deepEqual(literalSearch('', false)('abc'), [])
})
