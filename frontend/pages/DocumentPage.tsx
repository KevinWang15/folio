import { msg } from '../i18n/messages.ts'
import type { CollabWsStatus, SaveState } from '../editor/roomSync.ts'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import type { CollabPeer } from 'markora/collab'
import type { OverlappingHighlightPolicy } from 'markora/comments'
import {
  ATTACHMENT_IMAGE_ACCEPT,
  formatAttachmentSize,
  type AttachmentMetadata,
} from '#shared/attachments.ts'
import { countWords } from '#shared/markdown.ts'
import { docPath, type CommentThreadView, type DocumentDetail } from '#shared/documents.ts'
import { api, ApiError, isAbortError } from '../api.ts'
import { MarkdownText } from '../ui/MarkdownText.tsx'
import { syncPreferences } from '../lib/preferences.ts'
import { useFileDrop } from '../components/useFileDrop.tsx'
import { FileUploadField } from '../components/FileUploadField.tsx'
import { attachmentHref, attachmentDownloadHref, deleteAttachment, listDocumentAttachments } from '../lib/attachments.ts'
import { notify } from '../lib/notify.ts'
import { pageDataContext, pageKey, usePageData } from '../lib/pageContext.ts'
import { pagePartsContext } from '../lib/pageParts.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { useHookValue } from '../plugins/registry.ts'
import type { RenderItem } from '../plugins/types.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx'
import { AvatarGroup, Badge, Button, confirm, Icon, IconButton, LoadingStatus, Modal, Segmented, SyncBadge, type MenuEntry } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { DocumentToolsMenu } from '../editor/DocumentToolsMenu.tsx'
import { FavoriteButton, ShareDocumentButton } from '../workspace/DocumentMenu.tsx'
import { documentChanged, useDocumentChange } from '../workspace/documentActions.ts'
import { renameDocument } from '../workspace/documentCommands.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { classifyAttachmentFile } from '../editor/attachmentExtension.ts'
import { FolioEditor, OutlineList, type EditorMode, type FolioEditorHandle, type OutlineHeading } from '../editor/FolioEditor.tsx'
import { VersionHistoryDrawer } from '../editor/VersionHistoryDrawer.tsx'

type RightRail = null | 'outline' | 'comments' | 'suggestions' | 'files'

function readStoredWideCanvas(): boolean {
  try {
    return localStorage.getItem('folio.editorWidth') === 'wide'
  } catch {
    return false
  }
}

function LoadingLines() {
  return (
    <div className="fl-doc-loading__lines" aria-hidden="true">
      <span /><span /><span />
    </div>
  )
}

function DocumentLoading({ withTitle, retry }: { withTitle?: boolean; retry: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [])

  return (
    <div className="fl-doc-loading">
      {withTitle && <div className="fl-doc-loading__header" aria-hidden="true"><span /><span /></div>}
      <div className="fl-doc-loading__status">
        <span className="fl-spinner" aria-hidden="true" />
        <span role="status">{slow ? msg('Still loading document…') : msg('Loading document…')}</span>
        {slow && <Button size="sm" onClick={retry}>{msg('Retry')}</Button>}
      </div>
      <LoadingLines />
      <LoadingLines />
    </div>
  )
}

function commentDropTarget(target: EventTarget) {
  if (!(target instanceof Element)) return null
  const field = target.closest<HTMLElement>('.mdw-comment-markdown')
  return field?.querySelector<HTMLElement>('.mdw-comment-markdown__canvas:not([hidden])') ?? null
}

export function DocumentPage({
  forcedDocId,
  shareRef,
  sharedNavigation,
  allowExport = true,
}: {
  sharedNavigation?: React.ReactNode
  allowExport?: boolean
  forcedDocId?: string
  shareRef?: string
} = {}) {
  const params = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const docId = forcedDocId ?? params.id ?? ''
  const targetCommentId = searchParams.get('comment')
  const navigate = useNavigate()
  const { session } = useSession()
  const { setActiveDoc } = useWorkspace()

  const editorRef = useRef<FolioEditorHandle>(null)
  const [loadedDoc, setDoc] = useState<DocumentDetail | null>(null)
  const doc = loadedDoc?.id === docId ? loadedDoc : null
  const [editorReady, setEditorReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [liveMarkdown, setLiveMarkdown] = useState('')
  const [bodySync, setBodySync] = useState<SaveState>('idle')
  const [titleSync, setTitleSync] = useState<SaveState>('idle')
  const syncState = (['error', 'saving', 'saved'] as const).find(s => bodySync === s || titleSync === s) ?? 'idle'
  const [mode, setMode] = useState<EditorMode>('editing')
  const [sourceMode, setSourceMode] = useState(false)
  const uploadDestination = [doc?.spaceName, title || doc?.title || 'Untitled'].filter(Boolean).join(' / ')
  const canEditBody = !!doc?.capabilities.canWrite && doc.capabilities.canReview
  const acceptsFiles = editorReady && canEditBody && mode === 'editing' && !sourceMode
  const acceptsCommentFiles = editorReady && canEditBody && !!doc?.capabilities.canComment
  const drop = useFileDrop('insert', `${docId}:${acceptsFiles}:${acceptsCommentFiles}:${doc?.yjsEpoch}`)
  const [wideCanvas, setWideCanvas] = useState(readStoredWideCanvas)
  const [wsStatus, setWsStatus] = useState<CollabWsStatus>('connecting')
  const [activeHeadingPos, setActiveHeadingPos] = useState<number | null>(null)
  const [compactStudio, setCompactStudio] = useState(false)
  const canvasScrollRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const [rail, setRail] = useState<RightRail>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 1024 ? null : 'outline',
  )
  const [commentsEl, setCommentsEl] = useState<HTMLDivElement | null>(null)
  const [suggestionsEl, setSuggestionsEl] = useState<HTMLDivElement | null>(null)
  const [overlapPolicy, setOverlapPolicy] = useState<OverlappingHighlightPolicy>('allow')

  const [peers, setPeers] = useState<readonly CollabPeer[]>([])
  const [headings, setHeadings] = useState<OutlineHeading[]>([])
  const [suggestions, setSuggestions] = useState(0)
  const [threads, setThreads] = useState<CommentThreadView[] | null>(null)
  const documentThreads = threads?.filter(t => t.target === 'document')
  const documentCount = documentThreads?.filter(t => t.status === 'open').length ?? 0
  const openComments = threads?.filter(t => t.status === 'open').length ?? doc?.openCommentCount ?? 0

  const [historyOpen, setHistoryOpen] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [attachments, setAttachments] = useState<{ docId: string; files: AttachmentMetadata[] | null }>()
  const [attachmentRevision, setAttachmentRevision] = useState(0)
  const docAttachments = attachments?.docId === docId ? attachments.files : undefined
  const attachmentsLabel = docAttachments ? msg('Attachments ({length})', { length: docAttachments.length }) : msg('Attachments')
  const activeDocIdRef = useRef(docId)
  const editingTitle = useRef(false)
  const handledCommentDeepLinkRef = useRef<string | null>(null)
  const loadAbortRef = useRef<AbortController | null>(null)

  useEffect(() => { activeDocIdRef.current = docId }, [docId])

  // Sync hydrated server editorWidth preference
  useEffect(() => {
    const onHydrated = () => setWideCanvas(readStoredWideCanvas())
    window.addEventListener('folio:settings-hydrated', onHydrated)
    return () => window.removeEventListener('folio:settings-hydrated', onHydrated)
  }, [])

  const toggleWideCanvas = useCallback(() => {
    const next = !wideCanvas
    setWideCanvas(next)
    const width = next ? 'wide' : 'normal'
    try { localStorage.setItem('folio.editorWidth', width) } catch { /* ignore */ }
    if (session?.user) {
      return syncPreferences({ editorWidth: width })
    }
  }, [session?.user, wideCanvas])

  // Auto-grow document title textarea in browsers without CSS `field-sizing: content` (Firefox).
  useEffect(() => {
    const el = titleInputRef.current
    if (!el) return
    if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [title, doc?.id])

  // The outline can squeeze the editor even on desktop with a wide sidebar.
  // Close it once on entering a narrow layout. Explicitly reopened panels overlay the page.
  useEffect(() => {
    const studio = canvasScrollRef.current?.parentElement
    if (!studio) return
    let compact = false
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width < 680
      if (next && !compact) setRail(current => current === 'outline' ? null : current)
      compact = next
      setCompactStudio(next)
    })
    observer.observe(studio)
    return () => observer.disconnect()
  }, [doc?.id])

  // Outline scroll-spy: track which heading is currently nearest the top of the reading canvas.
  useEffect(() => {
    const container = canvasScrollRef.current
    if (!container || headings.length === 0) return
    const updateActive = () => {
      const top = container.getBoundingClientRect().top + 96
      const headingEls = container.querySelectorAll<HTMLElement>('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6')
      let activeIndex = 0
      headingEls.forEach((el, idx) => {
        if (el.getBoundingClientRect().top <= top) activeIndex = idx
      })
      const target = headings[activeIndex]
      if (target) setActiveHeadingPos(target.pos)
    }
    updateActive()
    container.addEventListener('scroll', updateActive, { passive: true })
    return () => container.removeEventListener('scroll', updateActive)
  }, [headings])

  const liveWordCount = useMemo(
    () => countWords(liveMarkdown),
    [liveMarkdown],
  )

  const loadDocument = useCallback(async () => {
    if (!docId) return
    loadAbortRef.current?.abort()
    const abort = new AbortController()
    loadAbortRef.current = abort
    setDoc(null)
    setEditorReady(false)
    setWsStatus('connecting')
    setError(null)
    setPeers([])
    setHeadings([])
    setThreads(null)
    setSuggestions(0)
    handledCommentDeepLinkRef.current = null
    setTitleSync('idle')
    setBodySync('idle')
    editingTitle.current = false
    setSourceMode(false)
    setHistoryOpen(false)
    setCoverOpen(false)
    try {
      const data = await api<DocumentDetail>(docPath(docId), { shareRef, signal: abort.signal })
      if (abort.signal.aborted) return
      setDoc(data)
      setTitle(data.title)
      setLiveMarkdown(data.markdown)
      setMode(data.capabilities.canWrite && data.capabilities.canReview ? 'editing' : data.capabilities.canSuggest ? 'suggesting' : 'viewing')
    } catch (err) {
      if (!abort.signal.aborted) {
        setError(err instanceof Error ? err.message : msg('Document not found'))
      }
    }
  }, [docId, shareRef, setHistoryOpen, setCoverOpen])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadDocument() })
    return () => {
      active = false
      loadAbortRef.current?.abort()
    }
  }, [loadDocument])

  useEffect(() => {
    document.title = `${doc ? title || doc.title : msg('Document')} · Folio`
  }, [title, doc])

  const jumpToThread = useCallback((thread: CommentThreadView) => {
    setRail(thread.target === 'passage' ? 'comments' : null)
    requestAnimationFrame(() => editorRef.current?.focusComment(thread))
  }, [])

  // Wait for the authorized snapshot before deciding which surface owns a deep link.
  const loadedDocId = doc?.id
  useEffect(() => {
    if (!targetCommentId) {
      handledCommentDeepLinkRef.current = null
      return
    }
    if (!threads || !editorReady || !loadedDocId) return
    const thread = threads.find(t => t.id === targetCommentId)
    const key = `${loadedDocId}:${targetCommentId}`
    if (!thread || handledCommentDeepLinkRef.current === key) return
    const frame = requestAnimationFrame(() => {
      handledCommentDeepLinkRef.current = key
      jumpToThread(thread)
    })
    return () => cancelAnimationFrame(frame)
  }, [targetCommentId, editorReady, loadedDocId, threads, jumpToThread])

  // Register live Markora document bridge for Ask AI / Build with AI client tools
  useEffect(() => {
    if (!doc || !editorReady) {
      setActiveDoc(null)
      return
    }
    setActiveDoc({
      documentId: doc.id,
      title: title || doc.title,
      spaceName: doc.spaceName,
      canWrite: canEditBody,
      canSuggest: doc.capabilities.canSuggest,
      getMarkdown: () => editorRef.current?.getMarkdown() ?? doc.markdown,
      setMarkdown: (md: string) => {
        editorRef.current?.setMarkdown(md)
        notify.success(msg('Document updated by Folio AI'))
      },
      setTitle: nextTitle => renameDocument(doc.id, nextTitle, shareRef),
      applyPatch: (patch, asSuggestion) => {
        const ok = editorRef.current?.applyAiPatch(patch, asSuggestion) ?? false
        if (ok) notify.success(asSuggestion ? msg('Folio AI proposed Tracked Suggestions') : msg('Folio AI edited the document'))
        return ok
      },
    })
    return () => setActiveDoc(null)
  }, [doc, editorReady, canEditBody, title, shareRef, setActiveDoc])

  const docContextKey = pageKey('doc', docId)
  const outlineContextKey = pageKey('doc-outline', docId)

  usePageData(
    docContextKey,
    useCallback(
      () =>
        doc
          ? {
              documentId: doc.id,
              title: title || doc.title,
              spaceName: doc.spaceName,
              ownerName: doc.ownerName,
              wordCount: doc.wordCount,
              markdown: editorReady ? editorRef.current?.getMarkdown() ?? doc.markdown : doc.markdown,
            }
          : null,
      [doc, title, editorReady],
    ),
  )

  usePageData(
    outlineContextKey,
    useCallback(
      () =>
        doc && editorReady
          ? {
              documentId: doc.id,
              title: title || doc.title,
              headings: headings.map(h => ({ level: h.level, text: h.text })),
            }
          : null,
      [doc, title, headings, editorReady],
    ),
  )

  const remoteTitle = (next: string) => {
    if (!doc || doc.id !== activeDocIdRef.current) return
    if (doc.title !== next) {
      void documentChanged({ type: 'renamed', id: doc.id, spaceId: doc.spaceId, title: next })
        .catch(err => { if (!isAbortError(err)) notify.warning(msg('Could not refresh the document title.')) })
    }
  }

  const commitTitle = async () => {
    if (!editingTitle.current) return
    editingTitle.current = false
    if (!doc || !doc.capabilities.canWrite) return
    const next = title.trim() || 'Untitled'
    if (next === doc.title) {
      setTitle(next)
      setTitleSync('idle')
      return
    }
    setTitleSync('saving')
    try {
      await renameDocument(doc.id, next, shareRef)
      if (activeDocIdRef.current === doc.id) setTitleSync('saved')
    } catch (error) {
      if (isAbortError(error)) return
      if (activeDocIdRef.current === doc.id) {
        setTitleSync('error')
        editingTitle.current = true
        notify.error(msg('Could not save the document title.'))
      }
    }
  }

  // Never replace unsaved editor content with a metadata response.
  useDocumentChange(change => {
    if (!doc || change.type === 'refresh') return
    const current = change.id === doc.id
    if (!current && !doc.breadcrumbs.some(b => b.id === change.id)) return
    if (change.type === 'trashed') {
      navigate('/')
    } else if (change.type === 'favorite' && current) {
      setDoc(prev => prev?.id === doc.id ? { ...prev, isFavorite: change.isFavorite } : prev)
    } else if (change.type === 'renamed') {
      if (current) {
        if (!editingTitle.current) setTitle(change.title)
        setDoc(prev => prev?.id === doc.id ? { ...prev, title: change.title,
          updatedAt: change.updatedAt ?? prev.updatedAt, updatedByName: change.updatedByName ?? prev.updatedByName } : prev)
      } else {
        setDoc(prev => prev?.id === doc.id ? {
          ...prev, breadcrumbs: prev.breadcrumbs.map(b => b.id === change.id ? { ...b, title: change.title } : b),
        } : prev)
      }
    } else if (change.type === 'moved') {
      const applyLocation = ({ spaceId, spaceName, spaceKind, parentId, breadcrumbs, capabilities }: DocumentDetail) => {
        setDoc(prev => prev?.id === doc.id ? { ...prev, spaceId, spaceName, spaceKind, parentId, breadcrumbs, capabilities } : prev)
      }
      if (current && !shareRef) applyLocation(change.destination)
      else void api<DocumentDetail>(docPath(doc.id), { shareRef }).then(applyLocation).catch(err => {
        if (!isAbortError(err) && activeDocIdRef.current === doc.id) notify.warning(msg('Reopen this page to refresh its location and access.'))
      })
    }
  })

  const reloadAttachments = useCallback(() => {
    setAttachments(undefined)
    setAttachmentRevision(n => n + 1)
  }, [])
  useEffect(() => {
    if (!docId) return
    const abort = new AbortController()
    const { signal } = abort
    void listDocumentAttachments(docId, { shareRef, signal }).then(
      files => { if (!signal.aborted) setAttachments({ docId, files }) },
      () => { if (!signal.aborted) setAttachments({ docId, files: null }) },
    )
    return () => abort.abort()
  }, [docId, shareRef, attachmentRevision])

  const attachmentsStatus = docAttachments === undefined
    ? <LoadingStatus>{msg('Loading attachments…')}</LoadingStatus>
    : docAttachments === null
      ? <div className="fl-row">{msg('Couldn’t load attachments.')} <Button size="sm" onClick={reloadAttachments}>{msg('Retry')}</Button></div>
      : null

  const coverKey = `cover:${docId}`
  const coverAction = usePendingAction(coverKey)
  const updateCover = useCallback(async (coverUrl: string | null) => {
    if (!doc || !doc.capabilities.canWrite) return
    try {
      await api(docPath(doc.id), {
        method: 'PATCH', shareRef,
        body: { coverUrl },
      })
      setDoc(prev => (prev?.id === doc.id ? { ...prev, coverUrl } : prev))
      setCoverOpen(false)
      notify.success(coverUrl ? msg('Cover image updated') : msg('Cover image removed'))
      reloadAttachments()
    } catch (err) {
      notify.error(err instanceof ApiError ? err.message : msg('Failed to update cover image.'))
    }
  }, [doc, shareRef, reloadAttachments, setCoverOpen])

  const pluginSidebarPanels = useHookValue('doc.sidebarPanels', [] as RenderItem[], items => items)

  const canSaveVersion = syncState !== 'saving' && syncState !== 'error' && editorReady && wsStatus === 'connected'
  const moreEntries: MenuEntry[] = [
    { kind: 'item', id: 'outline', label: rail === 'outline' ? msg('Hide outline') : msg('Show outline'), icon: 'outline', onSelect: () => setRail(r => r === 'outline' ? null : 'outline') },
    { kind: 'item', id: 'files', label: rail === 'files' ? msg('Hide attachments') : attachmentsLabel, icon: 'paperclip', onSelect: () => setRail(r => r === 'files' ? null : 'files') },
    { kind: 'item', id: 'source', label: sourceMode ? msg('Switch to visual editor') : msg('Switch to Markdown source'), icon: 'code', onSelect: () => setSourceMode(s => !s) },
  ]
  if (doc?.capabilities.canWrite) moreEntries.push({
    kind: 'item', id: 'cover', label: doc.coverUrl ? msg('Change cover image') : msg('Add cover image'), icon: 'image', onSelect: () => setCoverOpen(true),
  })

  const topbarLeft = doc ? (
    <div className="fl-breadcrumbs">
      {sharedNavigation ?? <span className="fl-breadcrumbs__ancestors" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Link to={`/spaces/${doc.spaceId}`}>{doc.spaceName}</Link>
        {doc.breadcrumbs.map(b => (
          <span key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>/</span>
            <Link to={`/docs/${b.id}`}>{b.title}</Link>
          </span>
        ))}
        <span>/</span>
      </span>}
      <span className="fl-breadcrumbs__current">{title || doc.title}</span>
      {!shareRef && <FavoriteButton doc={doc} className="fl-hide-mobile" />}
      <span className="fl-hide-mobile"><SyncBadge state={syncState} /></span>
    </div>
  ) : (
    <span className="fl-muted fl-small">{msg('Document')}</span>
  )

  const topbarRight = doc && editorReady ? (
    <>
      {peers.length > 0 && (
        <span className="fl-hide-tablet">
          <AvatarGroup
            people={peers.map(p => ({ id: String(p.clientId), name: p.user.name, color: p.user.color, avatar: p.user.avatar }))}
            size={24}
          />
        </span>
      )}
      <span className="fl-hide-mobile">
        <Segmented<EditorMode>
          ariaLabel={msg('Document mode')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'editing', label: msg('Edit'), icon: 'edit', disabled: !canEditBody },
            { value: 'suggesting', label: msg('Suggest'), icon: 'suggest', disabled: !doc.capabilities.canSuggest },
            { value: 'viewing', label: msg('View'), icon: 'eye' },
          ]}
        />
      </span>
      <ShareDocumentButton doc={doc} />
      <span className="fl-topbar__sep" />
      <IconButton
        icon="outline"
        label={msg('Document outline')}
        size="sm"
        className="fl-hide-mobile"
        aria-pressed={rail === 'outline'}
        onClick={() => setRail(r => (r === 'outline' ? null : 'outline'))}
      />
      {doc.capabilities.canReview && <>
        <span className="fl-icon-badge">
          <IconButton
            icon="comment"
            label={msg('Comments ({openComments})', { openComments })}
            size="sm"
            aria-pressed={rail === 'comments'}
            onClick={() => setRail(r => (r === 'comments' ? null : 'comments'))}
          />
          {openComments > 0 && <span className="fl-icon-badge__count">{openComments}</span>}
        </span>
        <span className="fl-icon-badge fl-hide-mobile">
          <IconButton
            icon="suggest"
            label={msg('Tracked changes ({suggestions})', { suggestions })}
            size="sm"
            aria-pressed={rail === 'suggestions'}
            onClick={() => setRail(r => (r === 'suggestions' ? null : 'suggestions'))}
          />
          {suggestions > 0 && <span className="fl-icon-badge__count">{suggestions}</span>}
        </span>
      </>}
      <IconButton
        icon="paperclip"
        label={attachmentsLabel}
        size="sm"
        aria-pressed={rail === 'files'}
        onClick={() => setRail(r => (r === 'files' ? null : 'files'))}
      />
      {doc.capabilities.canReview && <IconButton icon="history" label={msg('Version history')} size="sm" className="fl-hide-mobile" onClick={() => setHistoryOpen(true)} />}
      <DocumentToolsMenu key={doc.id} doc={doc} allowExport={allowExport} shareRef={shareRef} editor={{
        ref: editorRef, wide: wideCanvas, toggleWidth: toggleWideCanvas, hasText: !!liveMarkdown.trim(),
        replace: canEditBody && mode === 'editing', canSave: canSaveVersion, threads, jump: jumpToThread,
        history: () => setHistoryOpen(true), more: moreEntries,
      }} />
      <span className="fl-topbar__sep" />
    </>
  ) : null

  // A file dropped over a discussion must never fall through to the document body.
  function fileTarget(target: EventTarget) {
    if (!(target instanceof Element)) return null
    if (target.closest('.fl-discussion, .fl-studio__rail')) {
      return acceptsCommentFiles ? commentDropTarget(target) : null
    }
    return acceptsFiles ? target.closest<HTMLElement>('.fl-studio__canvas-scroll') : null
  }
  const fileDropProps = {
    ...drop.dragProps(acceptsCommentFiles || acceptsFiles, fileTarget),
    onDropCapture(event: React.DragEvent<HTMLElement>) {
      const target = fileTarget(event.target)
      drop.receive(event, target ? point => {
        const comment = target !== canvasScrollRef.current
        const accept = editorRef.current?.prepareFileDrop(point, comment ? target : undefined)
        const label = comment ? msg('a comment on {uploadDestination}', { uploadDestination }) : uploadDestination
        return accept ? { label, accept } : null
      } : null)
    },
  }

  if (doc && !doc.capabilities.canReview
    && !doc.capabilities.canWrite && !doc.capabilities.canShare && !doc.capabilities.canManageAccess && !doc.capabilities.canDelete) {
    return <AppFrame activeDocId={docId} topbarLeft={topbarLeft} topbarRight={<DocumentToolsMenu key={doc.id} doc={doc} shareRef={shareRef} allowExport={allowExport} />}>
      <div className="fl-page"><article className="fl-reader__article">
        <h1>{doc.title}</h1>
        <MarkdownText content={doc.markdown} resolveUrl={url => attachmentHref(url, shareRef)} />
        {attachmentsStatus ?? docAttachments?.map(file => <p key={file.id}><a href={attachmentHref(file.url, shareRef)}>{file.filename}</a></p>)}
      </article></div>
    </AppFrame>
  }

  return (
    <AppFrame activeDocId={docId} topbarLeft={topbarLeft} topbarRight={topbarRight}>
      {!doc && !error ? (
        <div className="fl-studio" data-compact={compactStudio || undefined}>
          <div className="fl-studio__canvas-scroll" ref={canvasScrollRef}>
            <div className={`fl-studio__doc ${wideCanvas ? 'fl-studio__doc--wide' : ''}`}>
              <DocumentLoading key={docId} withTitle retry={loadDocument} />
            </div>
          </div>
          {rail && !compactStudio && <div className="fl-studio__rail" aria-hidden="true" />}
        </div>
      ) : error || !doc ? (
        <div className="fl-page">
          <div className="fl-page__inner">
            <div className="fl-empty">
              <Icon name="alert" size={32} />
              <div className="fl-empty__title">{error ?? msg('Document not found')}</div>
              <Button onClick={() => navigate('/')}>{msg('Back to Home')}</Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="fl-studio" data-compact={compactStudio || undefined} {...pagePartsContext(msg('Document studio: {value}', { value: title || doc.title }))}>
          {drop.ui}
          <div
            ref={canvasScrollRef}
            className="fl-studio__canvas-scroll"
            {...fileDropProps}
          >
            <div
              className={`fl-studio__doc ${wideCanvas ? 'fl-studio__doc--wide' : ''}`}
              {...pageDataContext(`Document: ${title || doc.title}`, docContextKey)}
            >
              {doc.coverUrl && (
                <div className="fl-doc-cover">
                  <img
                    src={attachmentHref(doc.coverUrl, shareRef)}
                    alt={msg('{value} cover', { value: title || doc.title })}
                    draggable={false}
                  />
                  {doc.capabilities.canWrite && (
                    <div className="fl-doc-cover__actions">
                      <Button size="sm" icon="image" onClick={() => setCoverOpen(true)}>{msg('Change cover')}</Button>
                      <Button size="sm" variant="danger" icon="trash" actionKey={coverKey} onClick={() => updateCover(null)}>{msg('Remove')}</Button>
                    </div>
                  )}
                </div>
              )}

              <textarea
                ref={titleInputRef}
                rows={1}
                className="fl-studio__title-input"
                aria-label={msg('Document title')}
                value={title}
                maxLength={240}
                readOnly={!editorReady || !doc.capabilities.canWrite || titleSync === 'saving'}
                placeholder={msg('Untitled document')}
                onChange={e => {
                  editingTitle.current = true
                  setTitle(e.target.value.replace(/\r?\n/g, ' '))
                }}
                onBlur={() => void commitTitle()}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    ;(e.target as HTMLTextAreaElement).blur()
                  }
                }}
              />

              <div className="fl-studio__meta">
                <span>{msg('Owner:')} <strong>{doc.ownerName}</strong></span>
                <span>{msg('Updated {time} by {author}', { time: formatRelativeTime(doc.updatedAt), author: doc.updatedByName })}</span>
                <span>{msg('{count, plural, one {# word} other {# words}}', { count: liveWordCount })}</span>
                {mode !== 'editing' && (
                  <Badge tone={mode === 'suggesting' ? 'warning' : 'neutral'}>
                    {mode === 'suggesting' ? msg('Suggesting · changes are tracked') : msg('Read-only')}
                  </Badge>
                )}
                {doc.capabilities.canReview && wsStatus === 'disconnected' && <Badge tone="warning">{msg('Offline · reconnecting…')}</Badge>}
                {doc.capabilities.canReview && wsStatus === 'connected' && peers.length > 0 && <Badge tone="success">{peers.length + 1} {msg('live')}</Badge>}
                <button
                  type="button"
                  className="fl-btn fl-btn--sm fl-btn--ghost"
                  style={{ marginLeft: 'auto' }}
                  disabled={!editorReady}
                  onClick={() => setSourceMode(s => !s)}
                >
                  <Icon name="code" size={14} /> {sourceMode ? msg('Visual') : msg('Source')}
                </button>
              </div>

              <ErrorBoundary label="editor">
                {!editorReady && (wsStatus === 'disconnected' ? (
                  <div className="fl-reader__article">
                    <p role="status">{msg('Showing the last saved version. Editing will resume when connected.')}</p>
                    <MarkdownText content={doc.markdown} resolveUrl={url => attachmentHref(url, shareRef)} />
                  </div>
                ) : <DocumentLoading retry={loadDocument} />)}
                {bodySync === 'error' && (
                  <p role="alert">{msg('Changes are unsaved. Keep this page open while Folio retries.')}</p>
                )}
                <FolioEditor
                  ref={editorRef}
                  ready={editorReady}
                  onReadyChange={setEditorReady}
                  documentId={doc.id}
                  documentTitle={title || doc.title}
                  yjsEpoch={doc.yjsEpoch}
                  initialMarkdown={doc.markdown}
                  shareRef={shareRef}
                  currentUser={{
                    id: session?.user?.id,
                    name: session?.user?.name ?? 'Guest Reviewer',
                    username: session?.user?.username ?? 'guest',
                    avatar: session?.user?.avatar,
                  }}
                  mode={mode}
                  sourceMode={sourceMode}
                  commentsContainer={commentsEl}
                  suggestionsContainer={suggestionsEl}
                  canWrite={canEditBody}
                  canReview={doc.capabilities.canReview}
                  canComment={doc.capabilities.canComment}
                  canSuggest={doc.capabilities.canSuggest}
                  onMarkdownChange={setLiveMarkdown}
                  onSaveState={setBodySync}
                  onRemoteTitle={remoteTitle}
                  onPeersChange={setPeers}
                  onWsStatusChange={setWsStatus}
                  onHeadingsChange={setHeadings}
                  documentThreads={documentThreads}
                  onThreadsChange={setThreads}
                  onSuggestionsChange={setSuggestions}
                  onEpochResync={() => void loadDocument()}
                  onRequestOpenComments={() => setRail('comments')}
                  onAttachmentUploaded={reloadAttachments}
                />
              </ErrorBoundary>
            </div>
          </div>

          {/* Keep Comments & Suggestions panel mount nodes alive via hidden so active draft composers never discard! */}
          <aside
            className="fl-studio__rail"
            hidden={!rail || (!editorReady && compactStudio)}
            {...(rail === 'outline' ? pageDataContext(msg('Outline of {value}', { value: title || doc.title }), outlineContextKey) : {})}
          >
            <div className="fl-studio__rail-head">
              <span>
                {rail === 'outline'
                  ? msg('Outline')
                  : rail === 'comments'
                    ? msg('Inline comments ({value})', { value: openComments - documentCount })
                    : rail === 'files'
                      ? attachmentsLabel
                      : msg('Tracked Changes ({suggestions})', { suggestions })}
              </span>
              <IconButton icon="close" label={msg('Close panel')} size="sm" onClick={() => setRail(null)} />
            </div>

            {!editorReady && <div className="fl-studio__rail-body"><LoadingLines /></div>}
            <div className="fl-studio__rail-body" hidden={!editorReady}>
              <div hidden={rail !== 'outline'}>
                <OutlineList
                  headings={headings}
                  activePos={activeHeadingPos}
                  onJump={pos => {
                    setActiveHeadingPos(pos)
                    editorRef.current?.jumpToHeading(pos)
                  }}
                />
              </div>

              <div hidden={rail !== 'files'} className="fl-attachments-panel">
                {doc.capabilities.canWrite && (
                  <FileUploadField
                    compact
                    destination={uploadDestination}
                    documentId={doc.id}
                    shareRef={shareRef}
                    prompt="Upload file, HTML, PDF, or media"
                    onUploaded={() => {
                      notify.success(msg('Attachment uploaded'))
                      reloadAttachments()
                    }}
                  />
                )}

                {!docAttachments ? attachmentsStatus : docAttachments.length === 0 ? (
                  <p className="fl-muted fl-small" style={{ textAlign: 'center', padding: '16px 8px' }}>
                    {msg('No attachments on this document yet.')}</p>
                ) : (
                  <ul className="fl-attachments-list">
                    {docAttachments.map(item => {
                      const { badge } = classifyAttachmentFile(item.mimeType, item.filename)
                      const openHref = attachmentHref(item.url, shareRef)
                      const dlHref = attachmentDownloadHref(item.url, shareRef)
                      return (
                        <li key={item.id} className="fl-attachments-item">
                          <div className="fl-attachments-item__info">
                            <a
                              href={openHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="fl-attachments-item__name"
                              title={item.filename}
                            >
                              {item.filename}
                            </a>
                            <div className="fl-attachments-item__meta">
                              {badge && <Badge tone={badge === 'HTML' ? 'accent' : 'neutral'}>{badge}</Badge>}
                              <span>{formatAttachmentSize(item.sizeBytes)}</span>
                            </div>
                          </div>
                          <div className="fl-attachments-item__actions">
                            <a
                              href={openHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="fl-icon-btn fl-icon-btn--sm"
                              title={msg('Open in new tab')}
                              aria-label={msg('Open {filename}', { filename: item.filename })}
                            >
                              <Icon name="externalLink" size={14} />
                            </a>
                            <a
                              href={dlHref}
                              download={item.filename}
                              className="fl-icon-btn fl-icon-btn--sm"
                              title={msg('Download')}
                              aria-label={msg('Download {filename}', { filename: item.filename })}
                            >
                              <Icon name="download" size={14} />
                            </a>
                            {doc.capabilities.canWrite && mode === 'editing' && (
                              <IconButton
                                icon="plus"
                                size="sm"
                                label={msg('Insert {filename} into document', { filename: item.filename })}
                                onClick={() => {
                                  editorRef.current?.insertAttachment({ url: item.url, name: item.filename, kind: item.kind })
                                  notify.success(msg('Inserted {filename}', { filename: item.filename }))
                                }}
                              />
                            )}
                            {doc.capabilities.canWrite && (
                              <IconButton
                                icon="trash"
                                size="sm"
                                label={msg('Delete {filename}', { filename: item.filename })}
                                onClick={async () => {
                                  const ok = await confirm({
                                    title: msg('Delete attachment'),
                                    message: msg('Permanently delete "{filename}"? Any Markdown links referencing it will stop loading.', { filename: item.filename }),
                                    confirmLabel: msg('Delete'),
                                    tone: 'danger',
                                  })
                                  if (!ok) return
                                  try {
                                    await deleteAttachment(item.id, { shareRef })
                                    if (doc.coverUrl === item.url) {
                                      setDoc(prev => (prev ? { ...prev, coverUrl: null } : prev))
                                    }
                                    notify.success(msg('Deleted {filename}', { filename: item.filename }))
                                    reloadAttachments()
                                  } catch (err) {
                                    notify.error(err instanceof ApiError ? err.message : msg('Could not delete attachment.'))
                                  }
                                }}
                              />
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              <div hidden={rail !== 'comments'} style={{ display: rail === 'comments' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
                {(doc.capabilities.canComment || !!documentThreads?.length) && (
                  <Button icon="comment" disabled={!threads} onClick={() => {
                    setRail(null)
                    requestAnimationFrame(() => editorRef.current?.focusComment())
                  }}>{msg('Document comments ({count})', { count: documentCount })}</Button>
                )}
                {doc.capabilities.canComment && <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="fl-faint" style={{ fontSize: '0.76rem' }}>{msg('Overlap:')}</span>
                  <select
                    aria-label={msg('Highlight overlap policy')}
                    className="fl-select fl-select--sm"
                    value={overlapPolicy}
                    onChange={e => {
                      const p = e.target.value as OverlappingHighlightPolicy
                      setOverlapPolicy(p)
                      editorRef.current?.setOverlapPolicy(p)
                    }}
                  >
                    <option value="allow">{msg('Allow overlapping')}</option>
                    <option value="merge">{msg('Merge overlapping')}</option>
                    <option value="deleteOverlappedHighlight">{msg('Replace existing')}</option>
                    <option value="dontCreateNewHighlight">{msg('Block overlap')}</option>
                  </select>
                </div>}
                <div ref={setCommentsEl} {...fileDropProps} />
              </div>

              <div
                hidden={rail !== 'suggestions'}
                data-readonly-suggestions={!doc.capabilities.canWrite || undefined}
                style={{ display: rail === 'suggestions' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}
              >
                {doc.capabilities.canWrite && suggestions > 0 && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button size="sm" variant="primary" icon="check" onClick={() => editorRef.current?.acceptAllSuggestions()}>
                      {msg('Accept all')}</Button>
                    <Button size="sm" variant="danger" icon="close" onClick={() => editorRef.current?.rejectAllSuggestions()}>
                      {msg('Reject all')}</Button>
                  </div>
                )}
                <div ref={setSuggestionsEl} />
              </div>

              {pluginSidebarPanels.map(item => (
                <ErrorBoundary key={item.id} label={`plugin-sidebar:${item.id}`} fallback={() => null}>
                  <Fragment>{item.render()}</Fragment>
                </ErrorBoundary>
              ))}
            </div>
          </aside>
        </div>
      )}

      {doc && (
        <>
          <VersionHistoryDrawer
            key={`versions-${doc.id}`}
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            documentId={doc.id}
            canSave={canSaveVersion}
            shareRef={shareRef}
            canWrite={Boolean(session?.user) && doc.capabilities.canWrite}
            canRestore={Boolean(session?.user) && doc.capabilities.canRestoreVersion}
            onRestored={() => void loadDocument()}
          />
          <Modal
            open={coverOpen}
            onClose={() => setCoverOpen(false)}
            title={doc.coverUrl ? msg('Change Cover Image') : msg('Add Cover Image')}
            footer={
              <>
                {doc.coverUrl && (
                  <Button
                    variant="danger"
                    icon="trash"
                    actionKey={coverKey} onClick={() => updateCover(null)}
                    style={{ marginRight: 'auto' }}
                  >
                    {msg('Remove Cover')}</Button>
                )}
                <Button onClick={() => setCoverOpen(false)}>{msg('Close')}</Button>
              </>
            }
          >
            <FileUploadField
              destination={uploadDestination}
              documentId={doc.id}
              shareRef={shareRef}
              kind="image"
              accept={ATTACHMENT_IMAGE_ACCEPT}
              prompt="Drop a cover image or click to browse"
              disabled={coverAction.busy}
              onUploaded={uploaded => coverAction.run(() => updateCover(uploaded.url))}
            />
          </Modal>
        </>
      )}
    </AppFrame>
  )
}
