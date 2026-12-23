import { useSyncExternalStore } from 'react'

export const FOLIO_ASSISTANT_ID = 'folio-ai'

/** Tracks which floating assistant panel is open (at most one at a time; stays mounted when hidden). */
let shown: string | null = null
const listeners = new Set<() => void>()
const emit = () => { for (const listener of listeners) listener() }

export function openAssistant(id: string): void {
  shown = id
  emit()
}

export function closeAssistant(id: string): void {
  if (shown === id) {
    shown = null
    emit()
  }
}

export function toggleAssistant(id: string): void {
  shown = shown === id ? null : id
  emit()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useAssistantOpen(id: string): boolean {
  return useSyncExternalStore(subscribe, () => shown === id, () => false)
}
