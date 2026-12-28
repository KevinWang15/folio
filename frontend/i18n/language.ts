import { isLanguagePreference, type LanguagePreference } from '#shared/locale.ts'
import { getLocale, getPreference, setLanguage, subscribe } from './messages.ts'

const storageKey = 'folio.language'
function browserPreference(): LanguagePreference {
  try {
    const saved = localStorage.getItem(storageKey)
    if (isLanguagePreference(saved)) return saved
  } catch { /* Storage can be disabled. */ }
  return 'system'
}

export function applyLanguage(preference: LanguagePreference | null, remember = false) {
  preference ??= browserPreference()
  if (remember) {
    try { localStorage.setItem(storageKey, preference) } catch { /* Session only. */ }
  }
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
