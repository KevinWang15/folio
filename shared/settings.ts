import type { LanguagePreference } from '#shared/locale.ts'

export interface UserSettings {
  language: LanguagePreference | null
  theme: 'system' | 'light' | 'dark'
  sidebarCollapsed: boolean
  editorWidth: 'normal' | 'wide'
}

export const SETTINGS_PATH = '/api/settings'

export const DEFAULT_SETTINGS: Readonly<UserSettings> = {
  language: null,
  theme: 'system',
  sidebarCollapsed: false,
  editorWidth: 'normal',
}

export type SettingsPatch = {
  [Key in keyof UserSettings]?: NonNullable<UserSettings[Key]>
}
