import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { LanguageSelect } from '../i18n/LanguageSelect.tsx'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { isPlayableVideoAttachment, type AttachmentMetadata } from '#shared/attachments.ts'
import { SHARES_RESOLVE_PATH, type DocumentDetail, type SharingRole, type SharedPage } from '#shared/documents.ts'
import { signInPage } from '#shared/pages.ts'
import { api, ApiError } from '../api.ts'
import { attachmentHref, attachmentDownloadHref, listDocumentAttachments } from '../lib/attachments.ts'
import { withBase } from '../lib/base.ts'
import { exportDocument } from '../lib/exportDocument.ts'
import { pageRows } from '../lib/sharedPages.ts'
import { formatBytes } from '../lib/formatBytes.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Backdrop } from '../ui/Backdrop.tsx'
import { Alert, LoadingStatus, Button, Field, FolioMark, Icon } from '../ui/index.ts'
import { MarkdownText } from '../ui/MarkdownText.tsx'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { DocumentPage } from './lazyPages.ts'

interface SharedView {
  document: Pick<DocumentDetail, 'id' | 'title' | 'markdown' | 'coverUrl' | 'updatedAt'>
  pages: SharedPage[]
  grant?: { id: string; role: SharingRole; allowExport: boolean }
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

  const resolve = useCallback(async (pw?: string) => {
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    setLoading(true)
    setError(undefined)
    try {
      const result = token
        ? await api<SharedView>(SHARES_RESOLVE_PATH, {
            method: 'POST', body: { token, password: pw, pageId }, signal: abort.signal,
          })
        : await api<SharedView>('/api/publications/' + encodeURIComponent(root!) + (pageId ? '?pageId=' + encodeURIComponent(pageId) : ''),
            { signal: abort.signal })
      if (abort.signal.aborted) return
      setView(result)
    } catch (err) {
      if (abort.signal.aborted) return
      if (err instanceof ApiError && (err.code === 'sharePasswordRequired' || err.code === 'sharePasswordInvalid')) {
        setNeedsPassword(true)
        if (err.code === 'sharePasswordInvalid') setError(msg('Incorrect password.'))
      } else {
        setNeedsPassword(false)
        setNeedsLogin(err instanceof ApiError && err.code === 'signInRequired')
        setError(err instanceof Error ? err.message : msg('This page is unavailable.'))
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
    }
  }, [resolve])

  const editGrant = view?.grant?.role === 'viewer' ? undefined : view?.grant
  usePageTitle(editGrant ? null : view?.document.title ?? msg('Shared page'))
  const { onSubmit, busy } = usePendingForm(() => resolve(password))
  if (view) {
    if (editGrant) {
      const navigation = view.pages.length === 1 ? <span>{msg('Shared /')}</span> :
        <select aria-label={msg('Shared pages')} className="fl-select fl-reader__select" value={view.document.id}
          onChange={e => navigate(path + '/' + e.target.value)}>
          {pageRows(view.pages).map(p => <option key={p.id} value={p.id}>{'— '.repeat(p.depth)}{p.title}</option>)}
        </select>
      // Editing through a link happens in Folio's frame; the link's route itself has the whole screen.
      return <AppFrame>
        <DocumentPage forcedDocId={view.document.id} shareRef={editGrant.id}
          sharedNavigation={navigation} allowExport={editGrant.allowExport} />
      </AppFrame>
    }
    return <Reader view={view} path={path} />
  }
  return <div className="fl-auth-page">
    <Backdrop />
    <div className="fl-auth-page__theme"><LanguageSelect /></div>
    <div className="fl-auth-page__card">
      <FolioMark size={30} />
      <h1>{msg('Shared page')}</h1>
      {loading ? <LoadingStatus>{msg('Opening page…')}</LoadingStatus> : needsPassword ? (
        <form onSubmit={onSubmit} className="fl-share__stack">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label={msg('Enter link password')}>
            <input className="fl-input" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
          </Field>
          <Button type="submit" busy={busy} variant="primary" block>{msg('Unlock document')}</Button>
        </form>
      ) : needsLogin ? <Link className="fl-btn fl-btn--primary" to={signInPage(location.pathname)}>
        {msg('Sign in to open this link')}</Link> : <Alert tone="danger">{error ?? msg('This page is unavailable.')}</Alert>}
    </div>
  </div>
}

function Reader({ view, path }: { view: SharedView; path: string }) {
  const shareRef = view.grant?.id
  const { document: doc, grant, pages } = view
  const [files, setFiles] = useState<AttachmentMetadata[]>([])
  const [fileError, setFileError] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void listDocumentAttachments(doc.id, { shareRef, signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setFiles(data) })
      .catch(err => { if (!abort.signal.aborted) setFileError(err.message) })
    return () => abort.abort()
  }, [doc.id, shareRef])

  const ids = new Set(pages.map(page => page.id))
  const pagePath = (id: string) => path + (pages.some(p => p.id === id && !p.parentId) ? '' : '/' + id)
  const resolveUrl = (url: string) => {
    const match = /^\/docs\/([\da-f-]+)(#.*)?$/i.exec(url)
    if (match && ids.has(match[1]!)) return withBase(pagePath(match[1]!) + (match[2] ?? ''))
    return attachmentHref(url, shareRef)
  }
  return <div className="fl-reader">
    <header>
      <FolioMark size={24} /><strong>Folio</strong>
      <span className="fl-muted fl-small">{shareRef ? msg('Shared page') : msg('Published page')}</span>
      <LanguageSelect />
      {grant?.allowExport && <div>
        <Button size="sm" icon="download" onClick={() => exportDocument(doc, 'md', shareRef)}>Markdown</Button>
        <Button size="sm" icon="download" onClick={() => exportDocument(doc, 'html', shareRef)}>HTML</Button>
      </div>}
    </header>
    <main>
      {pages.length > 1 && <nav aria-label={msg('Shared pages')}>
        {pages.length > 8 && <input className="fl-input" type="search" aria-label={msg('Filter pages')} placeholder={msg('Filter pages…')}
          value={query} onChange={e => setQuery(e.target.value)} />}
        {pageRows(pages).filter(p => p.title.toLowerCase().includes(query.toLowerCase())).map(page => (
          <Link key={page.id} to={pagePath(page.id)} aria-current={doc.id === page.id ? 'page' : undefined}
            style={{ '--depth': query ? 0 : Math.min(page.depth, 7) } as CSSProperties}>{page.title}</Link>
        ))}
      </nav>}
      <article className="fl-reader__article">
        {doc.coverUrl && <img className="fl-reader__cover" src={resolveUrl(doc.coverUrl)} alt="" />}
        <h1>{doc.title}</h1>
        <p className="fl-muted fl-small">{msg('Updated')} {formatDateTime(doc.updatedAt)}</p>
        <MarkdownText content={doc.markdown} resolveUrl={resolveUrl} />
        {fileError && <Alert tone="danger">{fileError}</Alert>}
        {files.length > 0 && <section>
          <h2>{msg('Attachments')}</h2>
          {files.map(file => <div key={file.id}>
            {isPlayableVideoAttachment(file.mimeType, file.filename) &&
              <video aria-label={file.filename} controls preload="metadata" src={resolveUrl(file.url)} />}
            <a href={attachmentDownloadHref(file.url, shareRef)}>
              <Icon name="download" size={15} /> {file.filename} <span className="fl-muted">{formatBytes(file.sizeBytes)}</span>
            </a>
          </div>)}
        </section>}
      </article>
    </main>
  </div>
}
