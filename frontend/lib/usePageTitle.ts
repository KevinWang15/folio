import { createContext, createElement, useContext, useEffect, type ReactNode } from 'react'
import { inDesktopApp } from '../desktopApp.ts'

/** Where a page's title goes when something other than the browser tab shows the page, such as a window. */
const PageTitleContext = createContext<((title: string) => void) | null>(null)

/** Pages inside report their titles to `onTitle` instead of the browser tab. Keep `onTitle` stable. */
export function PageTitleScope({ onTitle, children }: { onTitle: (title: string) => void; children?: ReactNode }) {
  return createElement(PageTitleContext.Provider, { value: onTitle }, children)
}

/**
 * A null label leaves the title to a nested page, such as the shared editor. In a browser the tab says
 * "<label> — Folio"; in the desktop app the window is Folio's already, so its title (the taskbar's, the
 * Window menu's and the title bar's: components/WindowTitleBar.tsx) is the label alone.
 */
export function usePageTitle(label: string | null) {
  const report = useContext(PageTitleContext)
  useEffect(() => {
    if (label === null) return
    if (report) return report(label)
    document.title = label ? (inDesktopApp ? label : `${label} — Folio`) : 'Folio'
    return () => { document.title = 'Folio' }
  }, [label, report])
}
