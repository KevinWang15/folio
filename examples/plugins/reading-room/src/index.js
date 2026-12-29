import { watchShortcuts } from './shortcuts.js'

export function activate(ctx) {
  return watchShortcuts(ctx)
}
