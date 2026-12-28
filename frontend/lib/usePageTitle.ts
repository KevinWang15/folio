import { useEffect } from 'react'

/** A null label leaves the title to a nested page, such as the shared editor. */
export function usePageTitle(label: string | null) {
  useEffect(() => {
    if (label === null) return
    document.title = label ? `${label} — Folio` : 'Folio'
    return () => { document.title = 'Folio' }
  }, [label])
}
