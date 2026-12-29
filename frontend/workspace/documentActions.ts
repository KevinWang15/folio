import { useEffect, useEffectEvent } from 'react'
import type { DocumentDetail, DocumentTreeNode } from '#shared/documents.ts'
import { msg } from '../i18n/messages.ts'

export const newPageKey = (spaceId: string, parentId?: string) => `new-page:${spaceId}:${parentId ?? ''}`
export const documentMenuKey = (id: string) => `document-menu:${id}`
export const favoriteKey = (id: string) => `favorite:${id}`

// Publish committed changes once. A write can finish after its menu or page
// has closed, so subscribers always act on the currently mounted view.
type DocumentChange =
  | { type: 'refresh' }
  | { type: 'created' | 'restored' | 'trashed'; id: string; spaceId: string }
  | { type: 'renamed'; id: string; spaceId: string; title: string; updatedAt?: string; updatedByName?: string }
  | { type: 'favorite'; id: string; spaceId: string; isFavorite: boolean }
  | { type: 'moved'; id: string; spaceId: string; destination: DocumentDetail }

type ChangeListener = (change: DocumentChange) => void | Promise<void>
const listeners = new Set<ChangeListener>()

export async function documentChanged(change: DocumentChange = { type: 'refresh' }) {
  // Keep structural actions busy until the affected trees have refreshed.
  await Promise.all(Array.from(listeners, listener => listener(change)))
}

export function useDocumentChange(listener: ChangeListener) {
  const handle = useEffectEvent(listener)
  useEffect(() => {
    const receive = (change: DocumentChange) => handle(change)
    listeners.add(receive)
    return () => { listeners.delete(receive) }
  }, [])
}

// A page can have children regardless of whether it is displayed as a folder.
export function documentPath(nodes: readonly DocumentTreeNode[], id: string): DocumentTreeNode[] | undefined {
  for (const node of nodes) {
    if (node.id === id) return [node]
    const branch = documentPath(node.children, id)
    if (branch) return [node, ...branch]
  }
}

// Copy just the affected branch. A star or title change needs no round-trip
// to rebuild a large tree. The caller still supersedes any older tree fetch.
export function updateTreeItem(nodes: DocumentTreeNode[], change: Extract<DocumentChange, { type: 'renamed' | 'favorite' }>): DocumentTreeNode[] {
  for (const [index, node] of nodes.entries()) {
    const match = node.id === change.id
    const children = match ? node.children : updateTreeItem(node.children, change)
    if (!match && children === node.children) continue
    const next = nodes.slice()
    next[index] = !match ? { ...node, children }
      : change.type === 'favorite' ? { ...node, isFavorite: change.isFavorite }
      : { ...node, title: change.title, updatedAt: change.updatedAt ?? node.updatedAt }
    return next
  }
  return nodes
}

export interface Destination {
  id: string | null
  title: string
  path: string
  folder: boolean
}

// Prune the whole moving branch. Only the server can see all ancestors and
// decide whether the resulting hierarchy changes anybody's access.
export function moveDestinations(nodes: DocumentTreeNode[], moving: string, spaceName: string) {
  const result: Destination[] = [{ id: null, title: spaceName, path: msg('Top level'), folder: true }]
  function visit(pages: DocumentTreeNode[], path: string) {
    for (const page of pages) {
      if (page.id === moving) continue
      result.push({ id: page.id, title: page.title, path, folder: page.docType === 'folder' })
      visit(page.children, path + ' / ' + page.title)
    }
  }
  visit(nodes, spaceName)
  return result
}
