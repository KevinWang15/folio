import assert from 'node:assert/strict'
import test from 'node:test'
import type { DocumentTreeNode } from '../shared/documents.ts'
import { documentPath, moveDestinations, updateTreeItem } from '../frontend/workspace/documentActions.ts'

function page(id: string, children: DocumentTreeNode[] = []): DocumentTreeNode {
  return {
    id, title: id, spaceId: 's', parentId: null, docType: 'doc', sortOrder: 0, icon: null,
    capabilities: { canWrite: true, canShare: false, canManageAccess: false, canDelete: false, canCreateChild: false, canDuplicate: false },
    updatedAt: '2026-01-01', isFavorite: false, isPinned: false,
    children: children.map(child => ({ ...child, parentId: id })),
  }
}

test('move destinations prune the full moving branch and distinguish pages with identical names', () => {
  const tree = [page('Main', [page('Move', [page('Child', [page('Leaf')])]), page('Peer')]), page('Other', [{ ...page('Peer 2'), title: 'Peer' }])]
  const options = moveDestinations(tree, 'Move', 'Work')
  assert.deepEqual(options.map(d => [d.title, d.path]), [
    ['Work', 'Top level'], ['Main', 'Work'], ['Peer', 'Work / Main'], ['Other', 'Work'], ['Peer', 'Work / Other'],
  ])
  assert.equal(moveDestinations([], 'Move', 'Empty')[0].id, null)
})

test('metadata updates preserve other branches, capabilities and unsaved tree state', () => {
  const tree = [page('Main', [page('Peer'), page('Child')]), page('Other')]
  const renamed = updateTreeItem(tree, { type: 'renamed', id: 'Child', title: 'New', spaceId: 's' })
  const starred = updateTreeItem(renamed, { type: 'favorite', id: 'Child', isFavorite: true, spaceId: 's' })
  assert.deepEqual(documentPath(starred, 'Child')?.map(n => n.title), ['Main', 'New'])
  assert.equal(starred[0].children[1].isFavorite, true)
  assert.equal(tree[0].children[1].isFavorite, false)
  assert.equal(tree[0].children[1].title, 'Child')
  assert.equal(starred[0].children[1].capabilities, tree[0].children[1].capabilities)
  assert.equal(starred[0].children[0], tree[0].children[0])
  assert.equal(starred[1], tree[1])
  assert.equal(updateTreeItem(tree, { type: 'renamed', id: 'Absent', title: 'New', spaceId: 's' }), tree)
})
