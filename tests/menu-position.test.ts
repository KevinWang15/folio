import assert from 'node:assert/strict'
import test from 'node:test'
import { menuPosition } from '../frontend/ui/menuPosition.ts'

const viewport = { width: 1200, height: 720 }
const menu = { width: 240, height: 480 }
const bounds = { left: 220, right: 248, top: 100, bottom: 128 }
const side = { bounds, placement: 'right-start' } as const

test('sidebar menus stay beside the trigger and slide up before scrolling', () => {
  assert.deepEqual(menuPosition(viewport, menu, side), { left: 254, top: 100, maxHeight: 704 })
  const last = { ...side, bounds: { ...bounds, top: 638, bottom: 666 } }
  assert.deepEqual(menuPosition(viewport, menu, last), { left: 254, top: 232, maxHeight: 704 })
  assert.deepEqual(menuPosition({ ...viewport, height: 320 }, menu, side), { left: 254, top: 8, maxHeight: 304 })
})

test('sidebar menus use the available vertical space when the right edge is too close', () => {
  const narrow = { width: 320, height: 640 }
  assert.deepEqual(menuPosition(narrow, menu, side), { left: 8, top: 134, maxHeight: 498 })
  const last = { ...side, bounds: { ...bounds, top: 580, bottom: 608 } }
  assert.deepEqual(menuPosition(narrow, menu, last), { left: 8, top: 94, maxHeight: 566 })
})

test('toolbar alignment and pointer menus retain their own anchors', () => {
  assert.equal(menuPosition(viewport, menu, { bounds, placement: 'bottom-start' }).left, 220)
  assert.deepEqual(menuPosition(viewport, menu, { bounds, placement: 'bottom-end' }), { left: 8, top: 134, maxHeight: 578 })
  assert.deepEqual(menuPosition(viewport, menu, { x: 1170, y: 680 }), { left: 952, top: 200, maxHeight: 672 })
})
