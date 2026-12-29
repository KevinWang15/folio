import { useEffect } from 'react'

// Whether a desktop is on screen, so notices fall back to Folio's own on pages without one, such as sign-in.
let mounted = 0
export const desktopShowing = () => mounted > 0
export function useDesktopShowing() {
  useEffect(() => {
    mounted++
    return () => { mounted-- }
  }, [])
}
