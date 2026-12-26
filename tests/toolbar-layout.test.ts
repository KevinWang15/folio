import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutToolbar } from '../frontend/editor/toolbarLayout.ts'

function groups(inTable = false) {
  const ranks = [[2, 2], [0], [1, 1, 5, 5, 3], [4, 4, 4], [7, 7, inTable ? 0 : 7], [6, 6, 6], [0]]
  return ranks.map((group, index) => group.map(rank => ({ rank, wide: index === 1 })))
}

test('all commands fit the 658px editor with both side panels open', () => {
  const tools = groups()
  const layout = layoutToolbar(tools, 658 - 12, false)
  assert.deepEqual(layout.visible, tools)
  assert.equal(layout.more, false)
})

test('mobile keeps text style, table actions and Find directly accessible', () => {
  const tools = groups(true)
  const layout = layoutToolbar(tools, 276, false)
  assert.equal(layout.more, true)
  assert.deepEqual(layout.visible, [tools[1], tools[2].slice(0, 2), [tools[4][2]], tools[6]])
})

test('resizing preserves each command exactly once and reserves space for the overflow menu', () => {
  for (const tools of [groups(), groups(true)]) {
    for (const plugins of [true, false]) {
      for (let width = 200; width <= 1120; width++) {
        const { visible, hidden, more, button, styleWidth, gap, divider } = layoutToolbar(tools, width, plugins)
        const shown = visible.flat()
        const all = [...shown, ...hidden.flat()]
        assert.equal(all.length, tools.flat().length)
        for (const tool of tools.flat()) assert.ok((tool.rank === 0 ? shown : all).includes(tool))
        assert.equal(more, plugins || hidden.length > 0)
        const separators = visible.length - 1
        const gaps = shown.length + Number(more) + separators - 1
        const size = shown.reduce((sum, tool) => sum + (tool.wide ? styleWidth : button), 0)
        assert.ok(size + Number(more) * button + gaps * gap + separators * divider <= width)
      }
    }
  }
})
