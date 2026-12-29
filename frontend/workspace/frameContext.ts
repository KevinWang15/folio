import { createContext } from 'react'

/**
 * What a page inside a frame talks to. Folio's own frame (`shell`) shows the page's document in the sidebar
 * and owns the navigation drawer; a page view (`view`, see PageView.tsx) shows the page on its own.
 */
export type FrameApi =
  | { kind: 'shell'; setActiveDocId: (id: string | undefined) => void; mobileNavOpen: boolean; toggleMobileNav: () => void }
  | { kind: 'view' }

export const FrameContext = createContext<FrameApi | null>(null)
