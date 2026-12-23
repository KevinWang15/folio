import { createContext, useContext } from 'react'

export const FOLIO_ASSISTANT_ID = 'folio-ask'

export interface AskHostValue {
  /** Lazily mounts and opens the floating AI panel (or switches it to settings). */
  openFloating: (options?: { page?: 'chat' | 'settings' | 'history' }) => void
  closeFloating: () => void
  toggleFloating: () => void
  floatingOpen: boolean
  /** Acquires the single live assistant view into an embedded host container (e.g. `/ask`). */
  acquireEmbeddedSlot: (el: HTMLDivElement) => () => void
  /** Remember the launcher element so closing the floating panel restores keyboard focus cleanly. */
  setLauncherElement: (el: HTMLElement | null) => void
  /** Ensures the lazy AI root is loaded (e.g. when opening Inline AI Copilot). */
  activate: () => void
}

export const AskHostContext = createContext<AskHostValue>({
  openFloating: () => undefined,
  closeFloating: () => undefined,
  toggleFloating: () => undefined,
  floatingOpen: false,
  acquireEmbeddedSlot: () => () => undefined,
  setLauncherElement: () => undefined,
  activate: () => undefined,
})

export function useAskHost(): AskHostValue {
  return useContext(AskHostContext)
}
