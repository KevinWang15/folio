import { useEffect, useState, type FormEvent } from 'react'
import {
  PASSWORD_LOGIN_LIMITS, SIGNUP_COMPLETE_PATH, SIGNUP_REQUEST_PATH, SIGNUP_RESEND_SECONDS,
  SIGNUP_USERNAME_PATTERN, SIGNUP_VERIFY_PATH, type CompleteSignupRequest,
} from '#shared/session.ts'
import { api, ApiError } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Button, Field, FolioMark } from '../ui/index.ts'
import { ThemeToggle } from '../workspace/ThemeToggle.tsx'

function RequestLink() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(0)

  useEffect(() => {
    if (!remaining) return
    const timer = setTimeout(() => setRemaining(remaining - 1), 1000)
    return () => clearTimeout(timer)
  }, [remaining])

  async function requestLink(event: FormEvent) {
    event.preventDefault()
    if (busy || (sent && remaining)) return
    setBusy(true)
    setError('')
    try {
      await api(SIGNUP_REQUEST_PATH, { method: 'POST', body: { email: email.trim() } })
      setSent(true)
      setRemaining(SIGNUP_RESEND_SECONDS)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not request a link. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="fl-auth-page__form" onSubmit={requestLink}>
      {sent ? (
        <div role="status">
          <h1>Check your inbox</h1>
          <p>If <strong>{email}</strong> is available, you’ll receive a link to finish signing up. It expires in 24 hours.</p>
          <p className="fl-muted">Already have an account? Sign in with your username or verified email.</p>
        </div>
      ) : (
        <>
          <div>
            <h1>Create your account</h1>
            <p className="fl-muted">Get a private space for your documents. We’ll email you a link to verify your address.</p>
          </div>
          <Field label="Email address">
            <input className="fl-input" type="email" autoComplete="email" placeholder="you@example.com"
              maxLength={200} required value={email} onChange={e => setEmail(e.target.value)} />
          </Field>
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button variant="primary" size="lg" block type="submit" busy={busy} disabled={sent && remaining > 0}>
        {!sent ? 'Send verification link' : remaining ? `Resend in ${remaining}s` : 'Resend link'}
      </Button>
      {sent && <Button disabled={busy} onClick={() => { setSent(false); setError('') }}>Use a different email</Button>}
    </form>
  )
}

function CompleteSignup({ token }: { token: string }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    window.history.replaceState(window.history.state, '', window.location.pathname)
    void api<{ email: string }>(SIGNUP_VERIFY_PATH, { method: 'POST', body: { token }, signal: controller.signal })
      .then(result => setEmail(result.email))
      .catch(err => {
        if (controller.signal.aborted) return
        setInvalid(true)
        setError(err instanceof ApiError && err.code === 'signupLinkInvalid' ? err.message : 'We couldn’t verify this link. Open the email again or request a new link.')
      })
    return () => controller.abort()
  }, [token])

  async function finish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const body: CompleteSignupRequest = {
      token, name: String(data.get('name')).trim(), username: String(data.get('username')).trim(), password: String(data.get('password')),
    }
    if (!body.name) { setError('Enter your display name.'); return }
    setError('')
    setBusy(true)
    try {
      await api(SIGNUP_COMPLETE_PATH, { method: 'POST', body })
      window.location.replace(withBase('/'))
    } catch (err) {
      setBusy(false)
      setInvalid(err instanceof ApiError && err.code === 'signupLinkInvalid')
      setError(err instanceof ApiError ? err.message : 'Could not create the account. Please try again.')
    }
  }

  if (invalid) return (
    <>
      <Alert tone="warning">{error}</Alert>
      <a className="fl-btn fl-btn--primary" href={withBase('/signup')}>Request a new link</a>
    </>
  )
  if (!email) return <p role="status">Checking your verification link…</p>
  return (
    <form className="fl-auth-page__form" onSubmit={finish}>
      <div>
        <h1>Finish signing up</h1>
        <p className="fl-muted">Verified email <strong>{email}</strong></p>
      </div>
      <Field label="Display name">
        <input className="fl-input" name="name" autoComplete="name" required maxLength={120} />
      </Field>
      <Field label="Username" hint="Use 3–40 letters, numbers, periods, underscores or hyphens. Start with a letter or number.">
        <input className="fl-input" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          required minLength={3} maxLength={40} pattern={SIGNUP_USERNAME_PATTERN} />
      </Field>
      <Field label="Password" hint={`At least ${PASSWORD_LOGIN_LIMITS.passwordMin} characters.`} htmlFor="signup-password">
        <div className="fl-auth-page__password">
          <input className="fl-input" id="signup-password" name="password" type={visible ? 'text' : 'password'} autoComplete="new-password"
            aria-describedby="signup-password-hint" required minLength={PASSWORD_LOGIN_LIMITS.passwordMin} maxLength={PASSWORD_LOGIN_LIMITS.passwordMax} />
          <Button size="sm" variant="ghost" onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</Button>
        </div>
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button variant="primary" size="lg" block type="submit" busy={busy}>Create account</Button>
    </form>
  )
}

export function SignupPage() {
  const { session, loading, loadError } = useSession()
  const [token, setToken] = useState(() => window.location.hash.slice(1))
  useEffect(() => {
    document.title = 'Create an account — Folio'
    // Pasting the link into the tab that requested it only changes the fragment.
    const readLink = () => setToken(window.location.hash.slice(1))
    window.addEventListener('hashchange', readLink)
    return () => window.removeEventListener('hashchange', readLink)
  }, [])
  return (
    <main className="fl-auth-page">
      <div className="fl-auth-page__theme"><ThemeToggle size="md" /></div>
      <div className="fl-auth-page__card">
        <div className="fl-auth-page__brand"><FolioMark size={32} /> Folio</div>
        {loading ? <p role="status">Loading…</p>
          : loadError ? <Alert tone="danger">{loadError}</Alert>
          : session?.user ? <p>You’re already signed in. Sign out before opening a link for another account.</p>
          : !session?.signupEnabled ? <p>Sign-up is closed. Contact your workspace administrator for an account.</p>
          : token ? <CompleteSignup key={token} token={token} /> : <RequestLink />}
        <p className="fl-auth-page__footer">
          {session?.user ? <a href={withBase('/')}>Go to workspace</a> : <a href={withBase('/login')}>Back to sign in</a>}
        </p>
      </div>
    </main>
  )
}
