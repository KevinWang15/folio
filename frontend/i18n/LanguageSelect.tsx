import { isLanguagePreference, locales } from '#shared/locale.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Icon } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { msg, useLanguage } from './messages.ts'

const names = { en: 'English', 'zh-CN': '简体中文', ja: '日本語' }

export function LanguageSelect() {
  const { session, canGlobal, loading, updateSettings } = useSession()
  const { preference } = useLanguage()
  const { busy, run } = usePendingAction('change-language')
  const account = !!session?.user
  return (
    <div className="fl-language">
      <Icon name="globe" size={15} />
      <select className="fl-select fl-select--sm" value={preference} aria-label={msg('Language')}
        disabled={busy || loading || (account && !canGlobal('setting.write'))}
        aria-busy={busy}
        onChange={e => {
          const language = e.currentTarget.value
          if (!isLanguagePreference(language)) return
          void run(() => updateSettings({ language }))
        }}>
        <option value="system">{msg('Browser language')}</option>
        {locales.map(locale => <option key={locale} lang={locale} value={locale}>{names[locale]}</option>)}
      </select>
    </div>
  )
}
