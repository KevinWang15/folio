// Copy xterm's character cells. This joins soft wraps and keeps real line
// breaks, without copying ANSI sequences or the renderer's padding.
export function attachClipboard(term, notice) {
  const element = term.element
  const doc = element.ownerDocument
  const win = doc.defaultView
  let dragging = false, disposed = false, warned = false

  async function copy() {
    if (!term.hasSelection()) return
    const text = term.getSelection()
    if (!text) return
    // Trigger xterm's native copy handler while the gesture is active.
    // A paste immediately after mouseup must see the new clipboard.
    try {
      if (doc.activeElement === term.textarea && doc.execCommand('copy')) return
    } catch { /* fall through to the Clipboard API */ }
    try {
      if (win.navigator.clipboard?.writeText) {
        await win.navigator.clipboard.writeText(text)
        return
      }
    } catch { /* denied: say how to copy instead, below */ }
    if (!disposed && !warned && term.getSelection() === text) {
      warned = true
      notice('Automatic copy unavailable. Select text and press Ctrl+C or Cmd+C.')
    }
  }

  // xterm can suppress a change event when the same cells are selected
  // again. Finish every drag once, even when released outside the terminal.
  function begin(event) {
    if (event.button === 0) dragging = true
  }
  function finish(event) {
    if (!dragging || event.button !== 0) return
    dragging = false
    copy()
  }
  function cancel() { dragging = false }
  element.addEventListener('mousedown', begin)
  win.addEventListener('mouseup', finish)
  win.addEventListener('blur', cancel)
  const selection = term.onSelectionChange(() => { if (!dragging) copy() })

  return {
    // Leave native copy and paste events to the browser and xterm. This
    // keeps paste inside a user gesture and requires no clipboard reads.
    handles(event) {
      if (event.altKey) return false
      const key = event.key.toLowerCase()
      if (key === 'insert' && (event.shiftKey || event.ctrlKey)) return true
      if (!event.ctrlKey && !event.metaKey) return false
      if (key === 'v') return true
      if (key !== 'c') return false
      if (!event.shiftKey) return term.hasSelection()
      event.preventDefault()
      copy()
      return true
    },
    dispose() {
      disposed = true
      selection.dispose()
      element.removeEventListener('mousedown', begin)
      win.removeEventListener('mouseup', finish)
      win.removeEventListener('blur', cancel)
    },
  }
}
