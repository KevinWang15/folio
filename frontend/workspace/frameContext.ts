import { createContext } from 'react'

/**
 * Where a page's top bar is drawn: in Folio's frame (`shell`), which owns the navigation drawer, or in a page
 * view (`view`, see PageView.tsx), which shows the page on its own.
 */
export type FrameApi =
  | { kind: 'shell'; mobileNavOpen: boolean; toggleMobileNav: () => void }
  | { kind: 'view' }

export const FrameContext = createContext<FrameApi | null>(null)
