import { useEffect } from 'react'

/** The event the notices hook sends Folio's notices on, for the terminal to print. */
export const NOTICE = 'linux-terminal:notice'

// Whether the terminal is on screen, so notices fall back to Folio's own on pages without it, such as sign-in.
let mounted = 0
export const terminalShowing = () => mounted > 0
export function useTerminalShowing() {
  useEffect(() => {
    mounted++
    return () => { mounted-- }
  }, [])
}
