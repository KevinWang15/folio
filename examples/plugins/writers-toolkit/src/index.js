import { loadSettings } from './settings.js'

// Runs when the plugin starts. The returned function runs when it stops.
export async function activate(ctx) {
  return loadSettings(ctx)
}
