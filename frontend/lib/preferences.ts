import { api, isAbortError } from '../api.ts'
import { notify } from './notify.ts'
import type { ThemeMode } from './theme.ts'

/** The interface has already applied the change locally when we sync it. */
export async function syncPreferences(body: { theme?: ThemeMode; editorWidth?: 'normal' | 'wide'; sidebarCollapsed?: boolean }) {
  try {
    await api('/api/settings', { method: 'PATCH', body })
  } catch (error) {
    if (isAbortError(error)) return
    notify.warning('Applied in this browser, but Folio could not save the change to your account.')
  }
}
