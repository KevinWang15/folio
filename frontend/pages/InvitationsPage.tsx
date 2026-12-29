import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { PendingInvitation } from '#shared/documents.ts'
import { signInPage } from '#shared/pages.ts'
import { api } from '../api.ts'
import { readStored, writeStored } from '../lib/browserStorage.ts'
import { coverageLabel } from '../lib/sharedPages.ts'
import { formatDateTime } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Backdrop } from '../ui/Backdrop.tsx'
import { Alert, Button, FolioMark, LoadingStatus } from '../ui/index.ts'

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
  return <div className="fl-auth-page">
    <Backdrop />
    <div className="fl-auth-page__card">
      <FolioMark size={30} />
      <h1>{msg('Document invitations')}</h1>
      {loading ? <LoadingStatus>{msg('Loading account…')}</LoadingStatus> : session?.user ? <Invitations standalone /> : <>
        <p className="fl-muted">{msg('Use the email address that received the invitation.')}</p>
        <Link className="fl-btn fl-btn--primary" to={signInPage('/invitations')}>{msg('Sign in')}</Link>
        {session?.signupEnabled && <Link to="/signup">{msg('Create an account')}</Link>}
      </>}
    </div>
  </div>
}

export function Invitations({ standalone = false }: { standalone?: boolean }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<PendingInvitation[]>()
  const [error, setError] = useState('')
  const [token] = useState(() => {
    const fragment = window.location.hash.slice(1)
    return standalone && /^[A-Za-z0-9_-]{43}$/.test(fragment) ? fragment : readStored(proofKey, 'session') ?? undefined
  })
  useEffect(() => {
    const abort = new AbortController()
    void api<{ invitations: PendingInvitation[] }>('/api/invitations/pending', {
      method: 'POST', body: { token }, signal: abort.signal,
    }).then(result => { if (!abort.signal.aborted) setItems(result.invitations) })
      .catch(err => { if (!abort.signal.aborted) setError(err.message) })
    return () => abort.abort()
  }, [token])

  if (error) return <Alert tone="danger">{error}</Alert>
  if (!items) return standalone ? <LoadingStatus>{msg('Checking invitations…')}</LoadingStatus> : null
  if (!items.length) return standalone ? <>
    <p>{msg('No pending invitations for this account. Check the address, or ask the sender for a new invitation.')}</p>
    <Link to="/">{msg('Go to Home')}</Link>
  </> : null
  return <section className="fl-share__stack">
    {!standalone && <strong>{msg('Document invitations')}</strong>}
    {items.map(item => <div key={item.id} className="fl-card fl-share__row">
      <div><strong>{item.title}</strong>
        <p>{item.inviter} {msg('invited you as')} {item.role} · {coverageLabel(item)}</p>
        <p>{msg('Expires')} {formatDateTime(item.expiresAt)}</p>
      </div>
      <Button variant="primary" actionKey={'accept:' + item.id} onClick={async () => {
        const result = await api<{ documentId: string }>('/api/invitations/' + item.id + '/accept', { method: 'POST', body: { token } })
        writeStored(proofKey, null, 'session')
        navigate('/docs/' + result.documentId)
      }}>{msg('Accept')}</Button>
    </div>)}
  </section>
}
