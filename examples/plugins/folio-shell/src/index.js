import { navigate } from '@folio/host'

// Ctrl+` (or ⌘+` on a Mac) opens the terminal from anywhere.
export function activate() {
  const onKeyDown = event => {
    if (event.key === '`' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault()
      navigate('/terminal')
    }
  }
  window.addEventListener('keydown', onKeyDown)
  return () => window.removeEventListener('keydown', onKeyDown)
}
