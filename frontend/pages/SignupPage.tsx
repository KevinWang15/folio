import { usePageTitle } from '../lib/usePageTitle.ts'
import { getLocale, msg } from '../i18n/messages.ts'
import { LanguageSelect } from '../i18n/LanguageSelect.tsx'
import { useEffect, useState } from 'react'
import { usePendingForm } from '../ui/usePendingAction.ts'
import {
  PASSWORD_LOGIN_LIMITS, SIGNUP_COMPLETE_PATH, SIGNUP_REQUEST_PATH, SIGNUP_RESEND_SECONDS,
  SIGNUP_USERNAME_PATTERN, SIGNUP_VERIFY_PATH, type CompleteSignupRequest,
} from '#shared/session.ts'
import { api, ApiError } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Backdrop } from '../ui/Backdrop.tsx'
import { Alert, Button, Field, FolioMark } from '../ui/index.ts'
import { ThemeToggle } from '../workspace/ThemeToggle.tsx'

function RequestLink() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(0)

  useEffect(() => {
    if (!remaining) return
    const timer = setTimeout(() => setRemaining(remaining - 1), 1000)
    return () => clearTimeout(timer)
  }, [remaining])

  const { busy, onSubmit: requestLink } = usePendingForm(async () => {
    if (sent && remaining) return
    setError('')
    try {
      await api(SIGNUP_REQUEST_PATH, { method: 'POST', body: { email: email.trim(), locale: getLocale() } })
      setSent(true)
      setRemaining(SIGNUP_RESEND_SECONDS)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : msg('Could not request a link. Please try again.'))
    }
  })

  return (
    <form className="fl-auth-page__form" onSubmit={requestLink}>
      {sent ? (
        <div role="status">
          <h1>{msg('Check your inbox')}</h1>
          <p>{msg('If {email} is available, you’ll receive a link to finish signing up. It expires in 24 hours.', { email })}</p>
          <p className="fl-muted">{msg('Already have an account? Sign in with your username or verified email.')}</p>
        </div>
      ) : (
        <>
          <div>
            <h1>{msg('Create your account')}</h1>
            <p className="fl-muted">{msg('Get a private space for your documents. We’ll email you a link to verify your address.')}</p>
          </div>
          <Field label={msg('Email address')}>
            <input className="fl-input" type="email" autoComplete="email" placeholder="you@example.com"
              maxLength={200} required value={email} onChange={e => setEmail(e.target.value)} />
          </Field>
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button variant="primary" size="lg" block type="submit" busy={busy} disabled={sent && remaining > 0}>
        {!sent ? msg('Send verification link') : remaining ? msg('Resend in {remaining}s', { remaining }) : msg('Resend link')}
      </Button>
      {sent && <Button disabled={busy} onClick={() => { setSent(false); setError('') }}>{msg('Use a different email')}</Button>}
    </form>
  )
}

function CompleteSignup({ token }: { token: string }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    window.history.replaceState(window.history.state, '', window.location.pathname)
    void api<{ email: string }>(SIGNUP_VERIFY_PATH, { method: 'POST', body: { token }, signal: controller.signal })
      .then(result => setEmail(result.email))
      .catch(err => {
        if (controller.signal.aborted) return
        setInvalid(true)
        setError(err instanceof ApiError && err.code === 'signupLinkInvalid' ? err.message : msg('We couldn’t verify this link. Open the email again or request a new link.'))
      })
    return () => controller.abort()
  }, [token])

  const [redirecting, setRedirecting] = useState(false)
  const { busy, onSubmit: finish } = usePendingForm(async event => {
    if (redirecting) return
    const data = new FormData(event.currentTarget)
    const body: CompleteSignupRequest = {
      token, name: String(data.get('name')).trim(), username: String(data.get('username')).trim(), password: String(data.get('password')),
    }
    if (!body.name) { setError(msg('Enter your display name.')); return }
    setError('')
    try {
      await api(SIGNUP_COMPLETE_PATH, { method: 'POST', body })
      setRedirecting(true)
      window.location.replace(withBase('/'))
    } catch (err) {
      setRedirecting(false)
      setInvalid(err instanceof ApiError && err.code === 'signupLinkInvalid')
      setError(err instanceof ApiError ? err.message : msg('Could not create the account. Please try again.'))
    }
  })

  if (invalid) return (
    <>
      <Alert tone="warning">{error}</Alert>
      <a className="fl-btn fl-btn--primary" href={withBase('/signup')}>{msg('Request a new link')}</a>
    </>
  )
  if (!email) return <p role="status">{msg('Checking your verification link…')}</p>
  return (
    <form className="fl-auth-page__form" onSubmit={finish}>
      <div>
        <h1>{msg('Finish signing up')}</h1>
        <p className="fl-muted">{msg('Verified email')} <strong>{email}</strong></p>
      </div>
      <Field label={msg('Display name')}>
        <input className="fl-input" name="name" autoComplete="name" required maxLength={120} />
      </Field>
      <Field label={msg('Username')} hint={msg('Use 3–40 letters, numbers, periods, underscores or hyphens. Start with a letter or number.')}>
        <input className="fl-input" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          required minLength={3} maxLength={40} pattern={SIGNUP_USERNAME_PATTERN} />
      </Field>
      <Field label={msg('Password')} hint={msg('At least {passwordMin} characters.', { passwordMin: PASSWORD_LOGIN_LIMITS.passwordMin })} htmlFor="signup-password">
        <div className="fl-auth-page__password">
          <input className="fl-input" id="signup-password" name="password" type={visible ? 'text' : 'password'} autoComplete="new-password"
            aria-describedby="signup-password-hint" required minLength={PASSWORD_LOGIN_LIMITS.passwordMin} maxLength={PASSWORD_LOGIN_LIMITS.passwordMax} />
          <Button size="sm" variant="ghost" onClick={() => setVisible(!visible)}>{visible ? msg('Hide') : msg('Show')}</Button>
        </div>
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button variant="primary" size="lg" block type="submit" busy={busy || redirecting}>{msg('Create account')}</Button>
    </form>
  )
}

export function SignupPage() {
  const { session, loading, loadError } = useSession()
  const [token, setToken] = useState(() => window.location.hash.slice(1))
  usePageTitle(msg('Create an account'))
  useEffect(() => {
    // Pasting the link into the tab that requested it only changes the fragment.
    const readLink = () => setToken(window.location.hash.slice(1))
    window.addEventListener('hashchange', readLink)
    return () => window.removeEventListener('hashchange', readLink)
  }, [])
  return (
    <main className="fl-auth-page">
      <Backdrop />
      <div className="fl-auth-page__theme">
        <LanguageSelect />
        <ThemeToggle size="md" />
      </div>
      <div className="fl-auth-page__card">
        <div className="fl-auth-page__brand"><FolioMark size={32} /> Folio</div>
        {loading ? <p role="status">{msg('Loading…')}</p>
          : loadError ? <Alert tone="danger">{loadError}</Alert>
          : session?.user ? <p>{msg('You’re already signed in. Sign out before opening a link for another account.')}</p>
          : !session?.signupEnabled ? <p>{msg('Sign-up is closed. Contact your workspace administrator for an account.')}</p>
          : token ? <CompleteSignup key={token} token={token} /> : <RequestLink />}
        <p className="fl-auth-page__footer">
          {session?.user ? <a href={withBase('/')}>{msg('Go to workspace')}</a> : <a href={withBase('/login')}>{msg('Back to sign in')}</a>}
        </p>
      </div>
    </main>
  )
}
