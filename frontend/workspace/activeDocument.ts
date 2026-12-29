import { useSyncExternalStore } from 'react'

/** The document open in the editor. The document page publishes it; Ask AI and plugins read it. */
export interface ActiveDocument {
  documentId: string
  title: string
  spaceId: string
  spaceName: string
  canWrite: boolean
  canSuggest: boolean
  getMarkdown: () => string
  setMarkdown: (markdown: string) => void
  setTitle: (title: string) => Promise<void>
  applyPatch: (patch: string, asSuggestion: boolean) => boolean
  /** Inserts Markdown at the cursor, replacing any selection. Returns false when the page can't be edited. */
  insertMarkdown: (markdown: string) => boolean
  selectedText: () => string
}

let current: ActiveDocument | null = null
let markdown = ''
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function setActiveDocument(next: ActiveDocument | null): void {
  current = next
  if (!next) markdown = ''
  emit()
}

/** Publishes the live Markdown of the active document as it is edited. */
export function setActiveMarkdown(next: string): void {
  if (next === markdown) return
  markdown = next
  emit()
}

export function getActiveDocument(): ActiveDocument | null {
  return current
}

export function useActiveDocument(): ActiveDocument | null {
  return useSyncExternalStore(subscribe, () => current, () => null)
}

/** The active document's Markdown, re-rendering as it changes. Empty when no document is open. */
export function useActiveMarkdown(): string {
  return useSyncExternalStore(subscribe, () => markdown, () => '')
}
