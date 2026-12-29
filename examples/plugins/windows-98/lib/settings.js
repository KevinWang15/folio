import { usePluginStorage } from '@folio/host'

const SETTINGS_KEY = 'settings'
const DEFAULT_SETTINGS = {
  desktopColor: '#008080',
  accentColor: '#000080',
  wallpaper: 'none',
  screensaver: 'flying',
  idleMinutes: 5,
}

/** The desktop's settings from Desktop Properties, kept in the plugin's storage. Returns `[settings, save]`. */
export function useSettings(ctx) {
  const [stored, save] = usePluginStorage(ctx, SETTINGS_KEY, null)
  return [{ ...DEFAULT_SETTINGS, ...stored }, save]
}
