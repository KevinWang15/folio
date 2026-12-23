import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useParams } from 'react-router'
import { SHARES_RESOLVE_PATH, type DocumentDetail } from '#shared/documents.ts'
import { api, ApiError } from '../api.ts'
import { Alert, Button, Field, FolioMark } from '../ui/index.ts'
import { DocumentPage } from './DocumentPage.tsx'

export function SharedDocPage() {
  const { token = '' } = useParams<{ token: string }>()
  const [password, setPassword] = useState('')
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>()
  const [needsPassword, setNeedsPassword] = useState(false)
  const [resolvedDocId, setResolvedDocId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const resolveToken = useCallback(async (pw?: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await api<{ document: DocumentDetail }>(`${SHARES_RESOLVE_PATH}/${encodeURIComponent(token)}/resolve`, {
        method: 'POST',
        body: pw ? { password: pw } : {},
      })
      setResolvedDocId(res.document.id)
      setSubmittedPassword(pw)
      setNeedsPassword(false)
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'sharePasswordRequired' || err.code === 'sharePasswordInvalid')) {
        setNeedsPassword(true)
        if (err.code === 'sharePasswordInvalid') setError('Incorrect password.')
      } else {
        setError(err instanceof Error ? err.message : 'Share link is invalid or expired.')
      }
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void resolveToken() })
    return () => { active = false }
  }, [resolveToken])

  if (resolvedDocId) {
    return <DocumentPage forcedDocId={resolvedDocId} shareToken={token} sharePassword={submittedPassword} />
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void resolveToken(password)
  }

  return (
    <div className="fl-auth-page">
      <div className="fl-auth-page__card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <FolioMark size={30} />
          <h1 style={{ fontSize: '1.25rem' }}>Shared Folio Document</h1>
        </div>
        {loading ? (
          <div style={{ textAlign: 'center', padding: 20 }}><span className="fl-spinner fl-spinner--lg" /></div>
        ) : needsPassword ? (
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="Enter link password">
              <input className="fl-input" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
            </Field>
            <Button type="submit" variant="primary" block>Unlock Document</Button>
          </form>
        ) : (
          <Alert tone="danger">{error ?? 'Unable to open shared link.'}</Alert>
        )}
      </div>
    </div>
  )
}
