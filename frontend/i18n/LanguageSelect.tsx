import { isLanguagePreference, locales } from '#shared/locale.ts'
import { api } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Icon } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { applyLanguage } from './language.ts'
import { msg, useLanguage } from './messages.ts'

const names = { en: 'English', 'zh-CN': '简体中文', ja: '日本語' }

export function LanguageSelect() {
  const { session, canGlobal, loading } = useSession()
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
          void run(async () => {
            if (account) await api('/api/settings', { method: 'PATCH', body: { language } })
            await applyLanguage(language, !account)
          })
        }}>
        <option value="system">{msg('Browser language')}</option>
        {locales.map(locale => <option key={locale} lang={locale} value={locale}>{names[locale]}</option>)}
      </select>
    </div>
  )
}
