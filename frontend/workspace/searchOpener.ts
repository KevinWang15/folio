// Lets code outside the workspace's React tree, such as plugins, open global search.
let openSearchDialog: (() => void) | null = null

export function setSearchOpener(open: (() => void) | null): void {
  openSearchDialog = open
}

/** Opens global search, as Ctrl K does. Does nothing while signed out. */
export function openSearch(): void {
  openSearchDialog?.()
}
