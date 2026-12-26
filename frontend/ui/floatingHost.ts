const dialogs = new Set<HTMLDialogElement>()
const topDialog = () => [...dialogs].at(-1)

// A native modal makes everything outside it inert, even a fixed toast with a high z-index.
// Move the same portal container to keep notifications and timers alive across nested dialogs.
export function showModalWithToasts(dialog: HTMLDialogElement) {
  if (!dialog.open) dialog.showModal()
  dialogs.add(dialog)
  const host = document.getElementById('toast-root')
  if (host) dialog.append(host)
  return () => {
    dialogs.delete(dialog)
    if (host?.parentElement === dialog) {
      const target = topDialog() ?? document.body
      target.append(host)
    }
  }
}

export function floatingHost(anchor?: Element | null): HTMLElement {
  const dialog = anchor?.closest?.('dialog') ?? topDialog() ?? document.querySelector('dialog[open]')
  return dialog instanceof HTMLElement ? dialog : document.body
}
