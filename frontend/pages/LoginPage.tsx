import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useState } from 'react'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { useNavigate, useSearchParams } from 'react-router'
import { SIGN_IN_PATH, SIGN_IN_PROBLEM_PARAM } from '#shared/session.ts'
import { errorMessage } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { sameSitePath } from '../lib/safeHref.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Button, Field, LoadingStatus } from '../ui/index.ts'
import { AuthPage } from './AuthPage.tsx'

export function LoginPage() {
  const { session, loading, signInPassword } = useSession()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const returnTo = sameSitePath(params.get('returnTo') ?? '') ?? '/'
  const problem = params.get(SIGN_IN_PROBLEM_PARAM)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  usePageTitle(msg('Sign in'))

  const { busy, onSubmit: submit } = usePendingForm(async () => {
    setError(null)
    try {
      await signInPassword(username, password)
      navigate(returnTo, { replace: true })
    } catch (err) {
      setError(errorMessage(err, msg('Sign-in failed.')))
    }
  })

  return (
    <AuthPage controls={['language', 'theme']}>
        <div className="fl-auth-page__form">
          <div>
            <h1>{msg('Sign in')}</h1>
            <p className="fl-muted">{msg('Collaborative Markdown docs and knowledge base')}</p>
          </div>

          {problem && (
            <Alert tone="warning">
              {problem === 'cancelled' ? msg('Single Sign-On was cancelled.') : msg('Single Sign-On failed. You can retry or use local credentials.')}
            </Alert>
          )}

          {/* Which ways to sign in exist comes with the session; until then, don't guess "password only". */}
          {loading && !session ? <LoadingStatus>{msg('Loading sign-in options…')}</LoadingStatus> : <>
          {session?.oidcEnabled && (
            <>
              <a
                href={withBase(`${SIGN_IN_PATH}?returnTo=${encodeURIComponent(returnTo)}`)}
                className="fl-btn fl-btn--primary fl-btn--lg fl-btn--block"
              >
                {msg('Continue with single sign-on')}</a>
              <div className="fl-auth-page__divider">{msg('or use your password')}</div>
            </>
          )}

          <form onSubmit={submit} className="fl-auth-page__form">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label={msg('Username or verified email')}>
              <input
                className="fl-input"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={e => setUsername(e.target.value)}
                required
              />
            </Field>
            <Field label={msg('Password')}>
              <input
                className="fl-input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant={session?.oidcEnabled ? 'default' : 'primary'} size="lg" block busy={busy}>
              {session?.oidcEnabled ? msg('Sign in with password') : msg('Sign in')}</Button>
          </form>
          </>}
        </div>

        {session?.signupEnabled && (
          <p className="fl-auth-page__footer">
            {msg('New to Folio?')} <a href={withBase('/signup')}>{msg('Create an account')}</a>
          </p>
        )}

        {import.meta.env.DEV && (
          <p className="fl-auth-page__hint">
            {msg('Seeded dev accounts: {admin} (admin), {members}. Password: {password}', {
              admin: 'ada', members: 'linus, mei, sam', password: 'Password123!',
            })}
          </p>
        )}
    </AuthPage>
  )
}
