import { isLanguagePreference, type LanguagePreference } from '#shared/locale.ts'
import { readStored, writeStored } from '../lib/browserStorage.ts'
import { getLocale, getPreference, setLanguage, subscribe } from './messages.ts'

const storageKey = 'folio.language'
function browserPreference(): LanguagePreference {
  const saved = readStored(storageKey)
  return isLanguagePreference(saved) ? saved : 'system'
}

export function applyLanguage(preference: LanguagePreference | null, remember = false) {
  preference ??= browserPreference()
  if (remember) writeStored(storageKey, preference)
  return setLanguage(preference, navigator.languages)
}

export function startLanguage() {
  const update = () => { document.documentElement.lang = getLocale() }
  subscribe(update)
  update()
  window.addEventListener('languagechange', () => {
    if (getPreference() === 'system') void applyLanguage('system')
  })
  return applyLanguage(null)
}
