import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { formatAttachmentSize, isPlayableVideoAttachment, type AttachmentMetadata } from '#shared/attachments.ts'
import { SHARES_RESOLVE_PATH, type DocumentDetail, type SharedPage } from '#shared/documents.ts'
import { api, ApiError } from '../api.ts'
import { appendShareToken, attachmentDownloadHref, listDocumentAttachments, registerShareMedia } from '../lib/attachments.ts'
import { withBase } from '../lib/base.ts'
import { exportDocument } from '../lib/exportDocument.ts'
import { pageRows } from '../lib/sharedPages.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Alert, LoadingStatus, Button, Field, FolioMark, Icon } from '../ui/index.ts'
import { MarkdownText } from '../ui/MarkdownText.tsx'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { DocumentPage } from './DocumentPage.tsx'

interface SharedView {
  document: Pick<DocumentDetail, 'id' | 'title' | 'markdown' | 'coverUrl' | 'updatedAt'>
  pages: SharedPage[]
  grant?: { id: string; includeReview: boolean; allowExport: boolean }
}

export function SharedDocPage() {
  const { token, root, pageId } = useParams()
  const path = token ? '/s/' + encodeURIComponent(token) : '/p/' + encodeURIComponent(root!)
  return <SharedDocView key={path + '/' + pageId} token={token} root={root} path={path} pageId={pageId} />
}

function SharedDocView({ token, root, path, pageId }: {
  token?: string; root?: string; pageId?: string; path: string
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const [password, setPassword] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [view, setView] = useState<SharedView>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const abortRef = useRef<AbortController | null>(null)
  const cleanup = useRef<(() => void) | undefined>(undefined)

  const resolve = useCallback(async (pw?: string) => {
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    setLoading(true)
    setError(undefined)
    try {
      const result = token
        ? await api<SharedView>(SHARES_RESOLVE_PATH + '/' + encodeURIComponent(token) + '/resolve', {
            method: 'POST', body: { password: pw, pageId }, signal: abort.signal,
          })
        : await api<SharedView>('/api/publications/' + encodeURIComponent(root!) + (pageId ? '?pageId=' + encodeURIComponent(pageId) : ''),
            { signal: abort.signal })
      if (abort.signal.aborted) return
      if (token && result.grant) cleanup.current = registerShareMedia(token, result.grant.id)
      setView(result)
    } catch (err) {
      if (abort.signal.aborted) return
      if (err instanceof ApiError && (err.code === 'sharePasswordRequired' || err.code === 'sharePasswordInvalid')) {
        setNeedsPassword(true)
        if (err.code === 'sharePasswordInvalid') setError('Incorrect password.')
      } else {
        setNeedsPassword(false)
        setNeedsLogin(err instanceof ApiError && err.code === 'signInRequired')
        setError(err instanceof Error ? err.message : 'This page is unavailable.')
      }
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }, [token, root, pageId])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void resolve() })
    return () => {
      active = false
      abortRef.current?.abort()
      cleanup.current?.()
    }
  }, [resolve])

  const { onSubmit, busy } = usePendingForm(() => resolve(password))
  if (view) {
    if (view.grant?.includeReview) {
      const navigation = view.pages.length === 1 ? <span>Shared / </span> :
        <select aria-label="Shared pages" className="fl-select fl-reader__select" value={view.document.id}
          onChange={e => navigate(path + '/' + e.target.value)}>
          {pageRows(view.pages).map(p => <option key={p.id} value={p.id}>{'— '.repeat(p.depth)}{p.title}</option>)}
        </select>
      return <DocumentPage forcedDocId={view.document.id} shareToken={token} sharePassword={password || undefined}
        sharedNavigation={navigation} allowExport={view.grant.allowExport} />
    }
    return <Reader view={view} path={path} token={token} />
  }
  return <div className="fl-auth-page">
    <div className="fl-auth-page__card">
      <FolioMark size={30} />
      <h1>Shared page</h1>
      {loading ? <LoadingStatus>Opening page…</LoadingStatus> : needsPassword ? (
        <form onSubmit={onSubmit} className="fl-share__stack">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Enter link password">
            <input className="fl-input" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
          </Field>
          <Button type="submit" busy={busy} variant="primary" block>Unlock Document</Button>
        </form>
      ) : needsLogin ? <Link className="fl-btn fl-btn--primary" to={'/login?returnTo=' + encodeURIComponent(location.pathname)}>
        Sign in to open this link
      </Link> : <Alert tone="danger">{error ?? 'This page is unavailable.'}</Alert>}
    </div>
  </div>
}

function Reader({ view, path, token }: { view: SharedView; path: string; token?: string }) {
  const { document: doc, grant, pages } = view
  const [files, setFiles] = useState<AttachmentMetadata[]>([])
  const [fileError, setFileError] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void listDocumentAttachments(doc.id, { shareToken: token, signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setFiles(data) })
      .catch(err => { if (!abort.signal.aborted) setFileError(err.message) })
    return () => abort.abort()
  }, [doc.id, token])

  const ids = new Set(pages.map(page => page.id))
  const pagePath = (id: string) => path + (pages.some(p => p.id === id && !p.parentId) ? '' : '/' + id)
  const resolveUrl = (url: string) => {
    const match = /^\/docs\/([\da-f-]+)(#.*)?$/i.exec(url)
    if (match && ids.has(match[1]!)) return withBase(pagePath(match[1]!) + (match[2] ?? ''))
    return appendShareToken(url, token)
  }
  return <div className="fl-reader">
    <header>
      <FolioMark size={24} /><strong>Folio</strong>
      <span className="fl-muted fl-small">{token ? 'Shared page' : 'Published page'}</span>
      {grant?.allowExport && <div>
        <Button size="sm" icon="download" onClick={() => exportDocument(doc, 'md', token)}>Markdown</Button>
        <Button size="sm" icon="download" onClick={() => exportDocument(doc, 'html', token)}>HTML</Button>
      </div>}
    </header>
    <main>
      {pages.length > 1 && <nav aria-label="Shared pages">
        {pages.length > 8 && <input className="fl-input" type="search" aria-label="Filter pages" placeholder="Filter pages…"
          value={query} onChange={e => setQuery(e.target.value)} />}
        {pageRows(pages).filter(p => p.title.toLowerCase().includes(query.toLowerCase())).map(page => (
          <Link key={page.id} to={pagePath(page.id)} aria-current={doc.id === page.id ? 'page' : undefined}
            style={{ paddingLeft: 10 + (query ? 0 : Math.min(page.depth, 7) * 14) }}>{page.title}</Link>
        ))}
      </nav>}
      <article className="fl-reader__article">
        {doc.coverUrl && <img className="fl-reader__cover" src={resolveUrl(doc.coverUrl)} alt="" />}
        <h1>{doc.title}</h1>
        <p className="fl-muted fl-small">Updated {formatDateTime(doc.updatedAt)}</p>
        <MarkdownText content={doc.markdown} resolveUrl={resolveUrl} />
        {fileError && <Alert tone="danger">{fileError}</Alert>}
        {files.length > 0 && <section>
          <h2>Attachments</h2>
          {files.map(file => <div key={file.id}>
            {isPlayableVideoAttachment(file.mimeType, file.filename) &&
              <video aria-label={file.filename} controls preload="metadata" src={resolveUrl(file.url)} />}
            <a href={attachmentDownloadHref(file.url, token)}>
              <Icon name="download" size={15} /> {file.filename} <span className="fl-muted">{formatAttachmentSize(file.sizeBytes)}</span>
            </a>
          </div>)}
        </section>}
      </article>
    </main>
  </div>
}
