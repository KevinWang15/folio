import { msg } from '../i18n/messages.ts'
import { api, isAbortError } from '../api.ts'
import { notify } from './notify.ts'
import type { UserSettings } from '#shared/settings.ts'

/** The interface has already applied the change locally when we sync it. */
export async function syncPreferences(body: Partial<UserSettings>) {
  try {
    await api('/api/settings', { method: 'PATCH', body })
  } catch (error) {
    if (isAbortError(error)) return
    notify.warning(msg('Applied in this browser, but Folio could not save the change to your account.'))
  }
}
