import assert from 'node:assert/strict'
import test from 'node:test'
import { countWords, extractHeadings, extractMarkdownSection, markdownParagraphText, markdownText } from '#shared/markdown.ts'

const sample = '# Overview\n\nHello @ada and @linus! 这是中文文档。\n\n## API Design\n\n`code` **bold**'

test('headings come from the Markdown outline, never from inside code fences', () => {
  assert.deepEqual(extractHeadings(sample).map(h => [h.level, h.text]), [[1, 'Overview'], [2, 'API Design']])
  const nested = ['# Real One', '````md', '```', '# Inside Nested Fence', '```', '````', '## Real Two'].join('\n')
  assert.deepEqual(extractHeadings(nested).map(h => h.text), ['Real One', 'Real Two'])
})

test('word counts include English words and each CJK character', () => {
  assert.equal(countWords(sample), 16)
})

test('plain text drops Markdown syntax but keeps identifiers and paragraphs', () => {
  assert.equal(markdownText(sample), 'Overview Hello @ada and @linus! 这是中文文档。 API Design code bold')
  assert.equal(markdownText('Configure `DATABASE_URL` and yjs_state with _emphasis_.'), 'Configure DATABASE_URL and yjs_state with emphasis.')
  assert.equal(markdownParagraphText('First paragraph.\n\nSecond paragraph.'), 'First paragraph.\n\nSecond paragraph.')
})

test('a section includes its subsections and skips # lines in code', () => {
  const markdown = [
    '# Release Pipeline',
    '## Overview',
    'Intro text',
    '## Rollback Gates',
    '```bash',
    '# Not a heading inside fence',
    'echo ok',
    '```',
    '### Latency Threshold',
    'Auto-rollback triggers when p99 exceeds 450ms for 3 consecutive minutes.',
  ].join('\n\n')
  const section = extractMarkdownSection(markdown, 'Rollback Gates')
  assert.ok(section)
  assert.equal(section.heading, 'Rollback Gates')
  assert.match(section.content, /### Latency Threshold/)
  assert.match(section.content, /450ms/)
  assert.equal(extractMarkdownSection(markdown, 'Not a heading inside fence'), null)
})
