import { msg } from '../../i18n/messages.ts'
import { Navigate, useParams } from 'react-router'
import { mayUseAi } from '#shared/session.ts'
import { desktopApp } from '../../desktopApp.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import type { IconName } from '../../ui/index.ts'
import { Topbar } from '../../workspace/AppFrame.tsx'
import { SectionLayout } from '../../workspace/Sections.tsx'
import { AiSection, NotificationsSection, PreferencesSection, ProfileSection } from './AccountSections.tsx'
import { DesktopSection } from './DesktopSection.tsx'
import { TokensSection } from './TokensSection.tsx'

type SettingsSectionId = 'profile' | 'preferences' | 'notifications' | 'ai' | 'tokens' | 'desktop'

const VIEWS: Record<SettingsSectionId, () => React.JSX.Element> = {
  profile: ProfileSection,
  preferences: PreferencesSection,
  notifications: NotificationsSection,
  ai: AiSection,
  tokens: TokensSection,
  desktop: DesktopSection,
}

export default function SettingsPage() {
  const { section } = useParams()
  const { session, canGlobal } = useSession()
  const sections: { id: SettingsSectionId; label: string; icon: IconName }[] = [
    { id: 'profile', label: msg('Profile'), icon: 'user' },
    { id: 'preferences', label: msg('Preferences'), icon: 'settings' },
    ...(canGlobal('notification.read') ? [{ id: 'notifications' as const, label: msg('Notifications'), icon: 'bell' as const }] : []),
    ...(mayUseAi(session) ? [{ id: 'ai' as const, label: msg('AI assistant'), icon: 'sparkles' as const }] : []),
    ...(canGlobal('token.read') ? [{ id: 'tokens' as const, label: msg('Access tokens'), icon: 'key' as const }] : []),
    // This computer's, in the desktop app's window only.
    ...(desktopApp ? [{ id: 'desktop' as const, label: msg('Desktop app'), icon: 'monitor' as const }] : []),
  ]
  const current = sections.find(s => s.id === section)
  if (!current) return <Navigate to={'/settings/' + sections[0]!.id} replace />
  const View = VIEWS[current.id]
  return (
    <>
      <Topbar title={<h1 className="fl-topbar__title">{msg('Settings')}</h1>} />
      <SectionLayout basePath="/settings" sections={sections} label={msg('Settings sections')}>
        <View key={current.id} />
      </SectionLayout>
    </>
  )
}
