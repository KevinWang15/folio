export const locales = ['en', 'zh-CN', 'ja'] as const
export type Locale = typeof locales[number]
export const languagePreferences = ['system', ...locales] as const
export type LanguagePreference = typeof languagePreferences[number]

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return languagePreferences.some(option => option === value)
}

export function resolveLocale(preference: LanguagePreference, languages: readonly string[]): Locale {
  if (preference !== 'system') return preference
  for (const tag of languages) {
    try {
      switch (new Intl.Locale(tag).language) {
        case 'en': return 'en'
        case 'ja': return 'ja'
        case 'zh': return 'zh-CN'
      }
    } catch { /* Ignore malformed browser language tags. */ }
  }
  return 'en'
}
