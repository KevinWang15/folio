import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { SIGN_IN_PATH, SIGN_IN_PROBLEM_PARAM } from '#shared/session.ts'
import { ApiError } from '../api.ts'
import { withBase } from '../lib/base.ts'
import { sameSitePath } from '../lib/safeHref.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Button, Field, FolioMark } from '../ui/index.ts'
import { ThemeToggle } from '../workspace/ThemeToggle.tsx'

export function LoginPage() {
  const { session, signInPassword } = useSession()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const returnTo = sameSitePath(params.get('returnTo') ?? '') ?? '/'
  const problem = params.get(SIGN_IN_PROBLEM_PARAM)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.title = 'Sign in — Folio'
  }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await signInPassword(username, password)
      navigate(returnTo, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="fl-auth-page">
      <div className="fl-auth-page__theme">
        <ThemeToggle size="md" />
      </div>

      <div className="fl-auth-page__card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <FolioMark size={34} />
          <div>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 720 }}>Sign in to Folio</h1>
            <p className="fl-muted fl-small">Collaborative Markdown Docs &amp; Knowledge Base</p>
          </div>
        </div>

        {problem && (
          <Alert tone="warning">
            {problem === 'cancelled' ? 'Single Sign-On was cancelled.' : 'Single Sign-On failed. You can retry or use local credentials.'}
          </Alert>
        )}

        {session?.oidcEnabled && (
          <>
            <a
              href={withBase(`${SIGN_IN_PATH}?returnTo=${encodeURIComponent(returnTo)}`)}
              className="fl-btn fl-btn--primary fl-btn--lg fl-btn--block"
              style={{ textDecoration: 'none' }}
            >
              Continue with Single Sign-On (OIDC)
            </a>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--fl-text-faint)', fontSize: '0.78rem' }}>
              <span style={{ flex: 1, height: 1, background: 'var(--fl-border)' }} />
              <span>or sign in with username &amp; password</span>
              <span style={{ flex: 1, height: 1, background: 'var(--fl-border)' }} />
            </div>
          </>
        )}

        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Username or verified email">
            <input
              className="fl-input"
              autoComplete="username"
              placeholder="Username or email"
              value={username}
              onChange={e => setUsername(e.target.value)}
              required
            />
          </Field>
          <Field label="Password">
            <input
              className="fl-input"
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
            />
          </Field>
          <Button type="submit" variant={session?.oidcEnabled ? 'default' : 'primary'} size="lg" block busy={busy}>
            Sign in with password
          </Button>
        </form>

        {session?.signupEnabled && (
          <p className="fl-auth-page__footer">
            New to Folio? <a href={withBase('/signup')}>Create an account</a>
          </p>
        )}

        {import.meta.env.DEV && (
          <p className="fl-faint" style={{ fontSize: '0.76rem', textAlign: 'center' }}>
            Seeded dev accounts: <code>ada</code> (Admin), <code>linus</code>, <code>mei</code>, <code>sam</code> · password <code>Password123!</code>
          </p>
        )}
      </div>
    </main>
  )
}
