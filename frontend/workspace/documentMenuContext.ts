import { createContext, useContext, type MouseEvent } from 'react'
import type { DocumentActionTarget } from '#shared/documents.ts'
import type { MenuAnchor, MenuEntry } from '../ui/Overlays.tsx'

export interface MenuOptions {
  doc: DocumentActionTarget
  shareRef?: string
  allowExport?: boolean
  editorEntries?: MenuEntry[]
}

// The Permissions report can open sharing without fetching document content.
type ShareTarget = Pick<DocumentActionTarget, 'id' | 'title'> & {
  capabilities: Pick<DocumentActionTarget['capabilities'], 'canShare' | 'canManageAccess'>
}

export type Overlay =
  | ({ kind: 'menu'; anchor: MenuAnchor; trigger?: string } & MenuOptions)
  | { kind: 'share'; doc: ShareTarget }
  | { kind: 'move' | 'rename'; doc: DocumentActionTarget; shareRef?: string }

export const DocumentMenuContext = createContext<{
  trigger?: string
  open: (overlay: Overlay) => void
} | null>(null)

export function useDocumentActions() {
  const actions = useContext(DocumentMenuContext)
  if (!actions) throw new Error('Document actions need a DocumentMenuProvider')
  return actions
}

export function useDocumentContextMenu() {
  const { open } = useDocumentActions()
  return (event: MouseEvent, doc: DocumentActionTarget) => {
    event.preventDefault()
    open({ kind: 'menu', doc, anchor: { x: event.clientX, y: event.clientY } })
  }
}
