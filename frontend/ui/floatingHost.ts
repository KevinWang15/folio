export function floatingHost(anchor?: Element | null): HTMLElement {
  const dialog = anchor?.closest?.('dialog') ?? document.querySelector('dialog[open]')
  return dialog instanceof HTMLElement ? dialog : document.body
}
