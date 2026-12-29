import { msg } from '../../i18n/messages.ts'
import { LanguageSelect } from '../../i18n/LanguageSelect.tsx'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { CHANGE_PASSWORD_PATH, PASSWORD_LOGIN_LIMITS } from '#shared/session.ts'
import type { UserSettings } from '#shared/settings.ts'
import { api, ApiError } from '../../api.ts'
import { useAskHost } from '../../assistant/askHostContext.ts'
import { useAiKeyStore } from '../../assistant/keyStore.ts'
import { AvatarUploadDialog } from '../../components/AvatarUploadDialog.tsx'
import { DesktopPushControl } from '../../notifications/DesktopPushControl.tsx'
import { notify } from '../../lib/notify.ts'
import { formatRelativeTime } from '../../lib/utils.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Alert, Avatar, Badge, Button, confirm, Field, LoadingStatus, Segmented } from '../../ui/index.ts'
import { usePendingForm } from '../../ui/usePendingAction.ts'
import { PageSection } from '../../workspace/Sections.tsx'

export function ProfileSection() {
  const { session, refresh, canGlobal } = useSession()
  const [avatarOpen, setAvatarOpen] = useState(false)
  const user = session?.user
  if (!user) return <></>
  const canEdit = canGlobal('setting.write')
  return (
    <PageSection title={msg('Profile')} description={msg('Your name and username come from your account. An administrator can change them.')}>
      <div className="fl-card fl-profile">
        <Avatar name={user.name} src={user.avatar} size={64} />
        <div>
          <strong>{user.name}</strong>
          <span>@{user.username}{user.email ? ` · ${user.email}` : ''}</span>
        </div>
        {canEdit && <Button size="sm" icon="camera" onClick={() => setAvatarOpen(true)}>
          {user.avatar ? msg('Change avatar') : msg('Upload avatar')}
        </Button>}
      </div>
      <AvatarUploadDialog open={avatarOpen} onClose={() => setAvatarOpen(false)} currentAvatar={user.avatar} onSaved={() => { void refresh() }} />
      {!session.impersonator && <PasswordCard />}
    </PageSection>
  )
}

function PasswordCard() {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const reset = () => { setOpen(false); setCurrent(''); setNext(''); setAgain(''); setError(null) }
  const { busy, onSubmit } = usePendingForm(async () => {
    setError(null)
    if (next.length < PASSWORD_LOGIN_LIMITS.passwordMin) {
      setError(msg('New password must be at least {passwordMin} characters.', { passwordMin: PASSWORD_LOGIN_LIMITS.passwordMin }))
      return
    }
    if (next !== again) {
      setError(msg('New password and confirmation do not match.'))
      return
    }
    try {
      await api(CHANGE_PASSWORD_PATH, { method: 'POST', body: { currentPassword: current, newPassword: next } })
      notify.success(msg('Password updated'))
      reset()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Failed to update password.'))
    }
  })
  return (
    <div className="fl-card fl-setting">
      <div className="fl-setting__row">
        <div>
          <h3>{msg('Password')}</h3>
          <p>{msg('Used to sign in with your username. Accounts that only use single sign-on do not need one.')}</p>
        </div>
        {!open && <Button size="sm" onClick={() => setOpen(true)}>{msg('Change password')}</Button>}
      </div>
      {open && <form className="fl-setting__form" onSubmit={onSubmit}>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={msg('Current password')}>
          <input className="fl-input" type="password" autoComplete="current-password" autoFocus value={current} onChange={e => setCurrent(e.target.value)} required />
        </Field>
        <Field label={msg('New password')} hint={msg('At least {passwordMin} characters.', { passwordMin: PASSWORD_LOGIN_LIMITS.passwordMin })}>
          <input className="fl-input" type="password" autoComplete="new-password" minLength={PASSWORD_LOGIN_LIMITS.passwordMin}
            value={next} onChange={e => setNext(e.target.value)} required />
        </Field>
        <Field label={msg('Confirm new password')}>
          <input className="fl-input" type="password" autoComplete="new-password" minLength={PASSWORD_LOGIN_LIMITS.passwordMin}
            value={again} onChange={e => setAgain(e.target.value)} required />
        </Field>
        <div className="fl-row">
          <Button type="submit" variant="primary" busy={busy}>{msg('Update password')}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={reset}>{msg('Cancel')}</Button>
        </div>
      </form>}
    </div>
  )
}

export function PreferencesSection() {
  const { settings, updateSettings } = useSession()
  const setting = (title: string, description: string, control: React.ReactNode) => (
    <div className="fl-setting__row">
      <div><h3>{title}</h3><p>{description}</p></div>
      {control}
    </div>
  )
  return (
    <PageSection title={msg('Preferences')} description={msg('Saved to your account and applied on every device.')}>
      <div className="fl-card fl-setting fl-setting--list">
        {setting(msg('Language'), msg('Browser language follows your device.'), <LanguageSelect />)}
        {setting(msg('Theme'), msg('System follows your device’s light or dark mode.'), (
          <Segmented<UserSettings['theme']> ariaLabel={msg('Theme')} value={settings.theme}
            onChange={theme => { void updateSettings({ theme }) }}
            options={[
              { value: 'system', label: msg('System') },
              { value: 'light', label: msg('Light'), icon: 'sun' },
              { value: 'dark', label: msg('Dark'), icon: 'moon' },
            ]} />
        ))}
        {setting(msg('Page width'), msg('Wide gives documents more room on large screens.'), (
          <Segmented<UserSettings['editorWidth']> ariaLabel={msg('Page width')} value={settings.editorWidth}
            onChange={editorWidth => { void updateSettings({ editorWidth }) }}
            options={[{ value: 'normal', label: msg('Standard') }, { value: 'wide', label: msg('Wide') }]} />
        ))}
      </div>
    </PageSection>
  )
}

export function NotificationsSection() {
  return (
    <PageSection title={msg('Notifications')} description={msg('Mentions, replies and shared documents arrive in your inbox.')}
      actions={<Link className="fl-btn fl-btn--sm" to="/notifications">{msg('Open inbox')}</Link>}>
      <DesktopPushControl variant="card" />
    </PageSection>
  )
}

export function AiSection() {
  const askHost = useAskHost()
  const { controller, state } = useAiKeyStore()
  useEffect(() => { controller.start() }, [controller])
  // Until the saved connection is checked, say so rather than guess "not configured".
  const checking = state.status === 'idle' || state.status === 'loading'
  return (
    <PageSection title={msg('AI assistant')}
      description={msg('Your browser connects directly to your configured OpenAI-compatible provider or gateway. Folio never proxies LLM calls.')}>
      <div className="fl-card fl-setting">
        {checking ? <LoadingStatus>{msg('Checking your saved connection…')}</LoadingStatus> : <>
        <div className="fl-setting__row">
          <div>
            <h3>{msg('Connection')}</h3>
            {state.status === 'ready' ? <dl className="fl-setting__facts">
              <dt>{msg('Endpoint')}</dt><dd><code>{state.key.baseUrl}</code></dd>
              <dt>{msg('Model')}</dt><dd><code>{state.key.model}</code></dd>
              <dt>{msg('Updated')}</dt><dd>{formatRelativeTime(state.key.updatedAt)}</dd>
            </dl> : <p>{msg('Connect a provider to use Ask AI and the inline copilot.')}</p>}
          </div>
          <Badge tone={state.status === 'ready' ? 'success' : state.status === 'failed' ? 'danger' : 'neutral'}>
            {state.status === 'ready' ? msg('Connected') : state.status === 'failed' ? msg('Needs attention') : msg('Not configured')}
          </Badge>
        </div>
        <div className="fl-row">
          <Button variant="primary" icon="sparkles" onClick={() => askHost.openFloating({ page: 'settings' })}>
            {state.status === 'ready' ? msg('Manage AI connection') : msg('Connect AI provider')}
          </Button>
          {state.status === 'ready' && <Button variant="danger" onClick={async () => {
            if (!await confirm({ title: msg('Disconnect AI provider'), message: msg('Remove your saved AI API key from Folio?'), confirmLabel: msg('Disconnect'), tone: 'danger' })) return
            await controller.remove()
            notify.success(msg('AI provider disconnected'))
          }}>{msg('Disconnect')}</Button>}
        </div>
        </>}
      </div>
    </PageSection>
  )
}
