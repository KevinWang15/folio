import assert from 'node:assert/strict'
import test from 'node:test'
import { applyPatch } from '#shared/textPatch.ts'

test('a patch applies several hunks, each found by its @@ anchor', () => {
  const original = ['# Title', '', 'First paragraph.', 'Second paragraph.', '', '## Footer', 'Draft status.'].join('\n')
  const patch = [
    '*** Begin Patch',
    '@@ # Title',
    ' # Title',
    ' ',
    '-First paragraph.',
    '+Updated first paragraph.',
    '@@ ## Footer',
    ' ## Footer',
    '-Draft status.',
    '+Published status.',
    '*** End Patch',
  ].join('\n')
  const applied = applyPatch(original, patch)
  assert.ok(applied.ok)
  assert.match(applied.text, /Updated first paragraph\./)
  assert.match(applied.text, /Published status\./)
  assert.equal(applied.hunks, 2)
})

test('a patch fails rather than guess where a hunk goes', () => {
  assert.equal(applyPatch('line1\nline2', '*** Begin Patch\n@@\n-Does not exist\n+Replacement\n*** End Patch').ok, false)
  // A hunk with only a trailing blank context line must not land at the top of the text.
  assert.equal(applyPatch('line1\nline2', '*** Begin Patch\n@@ line1\n+hello\n\n*** End Patch').ok, false)
  assert.equal(applyPatch('## Notes\nfoo\n## Notes\nbar', '*** Begin Patch\n@@ ## Notes\n-foo\n+baz\n*** End Patch').ok, false, 'an anchor that appears twice is ambiguous')
})
