import type { LanguagePreference } from '#shared/locale.ts'

export interface UserSettings {
  language: LanguagePreference | null
  theme: 'system' | 'light' | 'dark'
  sidebarCollapsed: boolean
  editorWidth: 'normal' | 'wide'
}
