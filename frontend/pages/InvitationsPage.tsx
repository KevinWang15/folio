import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { invitationAcceptPath, PENDING_INVITATIONS_PATH, type PendingInvitation } from '#shared/documents.ts'
import { docPage, signInPage } from '#shared/pages.ts'
import { api, errorMessage } from '../api.ts'
import { SHARING_ROLE_LABELS } from '../editor/sharingRoles.ts'
import { readStored, writeStored } from '../lib/browserStorage.ts'
import { coverageLabel } from '../lib/sharedPages.ts'
import { formatDateTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Button, LoadingStatus } from '../ui/index.ts'
import { AuthPage } from './AuthPage.tsx'

const proofKey = 'folio.invitation'

export function InvitationsPage() {
  usePageTitle(msg('Document invitations'))
  const { session, loading } = useSession()
  useEffect(() => {
    const token = window.location.hash.slice(1)
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
      writeStored(proofKey, token, 'session')
      window.history.replaceState(window.history.state, '', window.location.pathname)
    }
  }, [])
  return <AuthPage>
      <h1>{msg('Document invitations')}</h1>
      {loading ? <LoadingStatus>{msg('Loading account…')}</LoadingStatus> : session?.user ? <Invitations standalone /> : <>
        <p className="fl-muted">{msg('Use the email address that received the invitation.')}</p>
        <Link className="fl-btn fl-btn--primary" to={signInPage('/invitations')}>{msg('Sign in')}</Link>
        {session?.signupEnabled && <Link to="/signup">{msg('Create an account')}</Link>}
      </>}
  </AuthPage>
}

export function Invitations({ standalone = false }: { standalone?: boolean }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<PendingInvitation[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [token] = useState(() => {
    const fragment = window.location.hash.slice(1)
    return standalone && /^[A-Za-z0-9_-]{43}$/.test(fragment) ? fragment : readStored(proofKey, 'session') ?? undefined
  })
  useEffect(() => {
    const abort = new AbortController()
    void api<{ invitations: PendingInvitation[] }>(PENDING_INVITATIONS_PATH, {
      method: 'POST', body: { token }, signal: abort.signal,
    }).then(result => { if (!abort.signal.aborted) setItems(result.invitations) })
      .catch(err => { if (!abort.signal.aborted) setError(errorMessage(err, msg('Could not load invitations.'))) })
    return () => abort.abort()
  }, [token, attempt])

  if (error) return <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={() => { setError(''); setAttempt(n => n + 1) }}>{msg('Retry')}</Button>}>
    {error}
  </Alert>
  if (!items) return standalone ? <LoadingStatus>{msg('Checking invitations…')}</LoadingStatus> : null
  if (!items.length) return standalone ? <>
    <p>{msg('No pending invitations for this account. Check the address, or ask the sender for a new invitation.')}</p>
    <Link to="/">{msg('Go to Home')}</Link>
  </> : null
  return <section className="fl-share__stack">
    {!standalone && <strong>{msg('Document invitations')}</strong>}
    {items.map(item => <div key={item.id} className="fl-card fl-share__row">
      <div><strong>{item.title}</strong>
        <p>{[msg('Invited by {inviter}', { inviter: item.inviter }), SHARING_ROLE_LABELS[item.role], coverageLabel(item)].join(' · ')}</p>
        <p>{msg('Expires {date}', { date: formatDateTime(item.expiresAt) })}</p>
      </div>
      <Button variant="primary" actionKey={'accept:' + item.id} onClick={async () => {
        const result = await api<{ documentId: string }>(invitationAcceptPath(item.id), { method: 'POST', body: { token } })
        writeStored(proofKey, null, 'session')
        navigate(docPage(result.documentId))
      }}>{msg('Accept')}</Button>
    </div>)}
  </section>
}
