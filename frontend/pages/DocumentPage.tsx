import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import type { CollabPeer } from 'markora/collab'
import type { OverlappingHighlightPolicy } from 'markora/comments'
import {
  ATTACHMENT_IMAGE_ACCEPT,
  formatAttachmentSize,
  type AttachmentMetadata,
} from '#shared/attachments.ts'
import { docContentPath, docPath, FAVORITES_PATH, type DocumentDetail } from '#shared/documents.ts'
import { api, ApiError, rawFetch, isAbortError } from '../api.ts'
import { exportDocument } from '../lib/exportDocument.ts'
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
import { AvatarGroup, Badge, Button, confirm, FloatingMenu, Icon, IconButton, LoadingStatus, Modal, Segmented, SyncBadge, type MenuEntry } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { documentMenuKey, favoriteKey } from '../workspace/documentActions.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { classifyAttachmentFile } from '../editor/attachmentExtension.ts'
import { FolioEditor, OutlineList, type CollabWsStatus, type EditorMode, type FolioEditorHandle, type OutlineHeading } from '../editor/FolioEditor.tsx'
import { ShareModal } from '../editor/ShareModal.tsx'
import { VersionHistoryDrawer } from '../editor/VersionHistoryDrawer.tsx'

type RightRail = null | 'outline' | 'comments' | 'suggestions' | 'files'

function countMarkdownWords(markdown: string): number {
  const cjk = (markdown.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length
  const latin = markdown
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .replace(/[#*_`~[\]()>!|-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  return cjk + latin
}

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
        <span role="status">{slow ? 'Still loading document…' : 'Loading document…'}</span>
        {slow && <Button size="sm" onClick={retry}>Retry</Button>}
      </div>
      <LoadingLines />
      <LoadingLines />
    </div>
  )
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
  const { refreshTree, setActiveDoc } = useWorkspace()

  const editorRef = useRef<FolioEditorHandle>(null)
  const [loadedDoc, setDoc] = useState<DocumentDetail | null>(null)
  const doc = loadedDoc?.id === docId ? loadedDoc : null
  const [editorReady, setEditorReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [liveMarkdown, setLiveMarkdown] = useState('')
  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [mode, setMode] = useState<EditorMode>('editing')
  const [sourceMode, setSourceMode] = useState(false)
  const uploadDestination = [doc?.spaceName, title || doc?.title || 'Untitled'].filter(Boolean).join(' / ')
  const acceptsFiles = editorReady && !!doc?.capabilities.canWrite && mode === 'editing' && !sourceMode
  const drop = useFileDrop('insert', `${docId}:${acceptsFiles}:${doc?.yjsEpoch}`)
  const [wideCanvas, setWideCanvas] = useState(readStoredWideCanvas)
  const [wsStatus, setWsStatus] = useState<CollabWsStatus>('connecting')
  const [activeHeadingPos, setActiveHeadingPos] = useState<number | null>(null)
  const [compactStudio, setCompactStudio] = useState(false)
  const canvasScrollRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const [rail, setRail] = useState<RightRail>(() =>
    targetCommentId ? 'comments' : (typeof window !== 'undefined' && window.innerWidth <= 1024 ? null : 'outline'),
  )
  const [commentsEl, setCommentsEl] = useState<HTMLDivElement | null>(null)
  const [suggestionsEl, setSuggestionsEl] = useState<HTMLDivElement | null>(null)
  const [overlapPolicy, setOverlapPolicy] = useState<OverlappingHighlightPolicy>('allow')

  const [peers, setPeers] = useState<readonly CollabPeer[]>([])
  const [headings, setHeadings] = useState<OutlineHeading[]>([])
  const [counts, setCounts] = useState({ openComments: 0, suggestions: 0 })

  const [shareOpen, setShareOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [attachments, setAttachments] = useState<{ docId: string; files: AttachmentMetadata[] | null }>()
  const [attachmentRevision, setAttachmentRevision] = useState(0)
  const docAttachments = attachments?.docId === docId ? attachments.files : undefined
  const attachmentsLabel = docAttachments ? `Attachments (${docAttachments.length})` : 'Attachments'
  const [moreAnchor, setMoreAnchor] = useState<{ x: number; y: number; element?: Element | null } | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSaveRef = useRef<{
    docId: string
    markdown: string
    title: string
    yjsEpoch: number
    shareRef?: string
  } | null>(null)
  const saveSeqRef = useRef(0)
  const activeDocIdRef = useRef(docId)
  const titleRef = useRef(title)
  const handledCommentDeepLinkRef = useRef<string | null>(null)
  const loadAbortRef = useRef<AbortController | null>(null)

  useEffect(() => { activeDocIdRef.current = docId }, [docId])
  useEffect(() => { titleRef.current = title }, [title])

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
    () => (liveMarkdown ? countMarkdownWords(liveMarkdown) : (doc?.wordCount ?? 0)),
    [liveMarkdown, doc?.wordCount],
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
    setCounts({ openComments: 0, suggestions: 0 })
    setSyncState('idle')
    setSourceMode(false)
    setShareOpen(false)
    setHistoryOpen(false)
    setCoverOpen(false)
    setMoreAnchor(null)
    try {
      const data = await api<DocumentDetail>(docPath(docId), { shareRef, signal: abort.signal })
      if (abort.signal.aborted) return
      setDoc(data)
      setTitle(data.title)
      setLiveMarkdown(data.markdown)
      setCounts({ openComments: data.openCommentCount, suggestions: 0 })
      setMode(data.capabilities.canWrite ? 'editing' : data.capabilities.canSuggest ? 'suggesting' : 'viewing')
    } catch (err) {
      if (!abort.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Document not found')
      }
    }
  }, [docId, shareRef])

  const flushPendingSave = useCallback((opts?: { keepalive?: boolean }) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const pending = pendingSaveRef.current
    if (!pending) return
    pendingSaveRef.current = null
    const seq = ++saveSeqRef.current

    if (opts?.keepalive) {
      void rawFetch(docContentPath(pending.docId), {
        method: 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        shareRef: pending.shareRef,
        body: JSON.stringify({
          markdown: pending.markdown,
          title: pending.title,
          source: 'editor',
          yjsEpoch: pending.yjsEpoch,
        }),
      }).catch(() => undefined)
      return
    }

    void api<{ updatedAt: string; wordCount: number }>(docContentPath(pending.docId), {
      method: 'PUT',
      shareRef: pending.shareRef,
      body: {
        markdown: pending.markdown,
        title: pending.title,
        source: 'editor',
        yjsEpoch: pending.yjsEpoch,
      },
    })
      .then(res => {
        if (activeDocIdRef.current !== pending.docId) return
        setDoc(prev => (prev && prev.id === pending.docId ? { ...prev, markdown: pending.markdown, wordCount: res.wordCount, updatedAt: res.updatedAt } : prev))
        if (saveSeqRef.current === seq) setSyncState('saved')
      })
      .catch(err => {
        if (activeDocIdRef.current !== pending.docId) return
        if (err instanceof ApiError && err.code === 'conflict') {
          notify.info('Document was updated elsewhere — reloading latest version…')
          void loadDocument()
          return
        }
        if (saveSeqRef.current === seq) setSyncState('error')
      })
  }, [loadDocument])

  const flushEditor = useCallback(() => {
    editorRef.current?.flush()
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadDocument() })
    return () => {
      active = false
      loadAbortRef.current?.abort()
      flushEditor()
      flushPendingSave()
    }
  }, [loadDocument, flushEditor, flushPendingSave])

  useEffect(() => {
    const onPageHide = () => {
      flushEditor()
      flushPendingSave({ keepalive: true })
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [flushEditor, flushPendingSave])

  useEffect(() => {
    document.title = `${doc ? title || doc.title : 'Document'} · Folio`
  }, [title, doc])

  // Honor `?comment=<id>` search deep link once per navigation (never re-trigger on autosave).
  const loadedDocId = doc?.id ?? null
  useEffect(() => {
    if (!targetCommentId || !editorReady || !loadedDocId) return
    const key = `${loadedDocId}:${targetCommentId}`
    if (handledCommentDeepLinkRef.current === key) return
    const timer = setTimeout(() => {
      handledCommentDeepLinkRef.current = key
      setRail('comments')
      editorRef.current?.focusComment(targetCommentId)
    }, 350)
    return () => clearTimeout(timer)
  }, [targetCommentId, editorReady, loadedDocId])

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
      canWrite: doc.capabilities.canWrite,
      canSuggest: doc.capabilities.canSuggest,
      getMarkdown: () => editorRef.current?.getMarkdown() ?? doc.markdown,
      setMarkdown: (md: string) => {
        editorRef.current?.setMarkdown(md)
        notify.success('Document updated by Folio AI')
      },
      setTitle: (nextTitle: string) => {
        const trimmed = nextTitle.trim() || 'Untitled'
        const targetDocId = doc.id
        const targetSpaceId = doc.spaceId
        setTitle(trimmed)
        void api<DocumentDetail>(docPath(targetDocId), { method: 'PATCH', shareRef, body: { title: trimmed } })
          .then(updated => {
            setDoc(prev => (prev && prev.id === targetDocId ? updated : prev))
            void refreshTree(targetSpaceId).catch(() => undefined)
          })
          .catch((error: unknown) => {
            if (isAbortError(error)) return
            notify.error('Could not save the document title.')
          })
      },
      applyPatch: (patch, asSuggestion) => {
        const ok = editorRef.current?.applyAiPatch(patch, asSuggestion) ?? false
        if (ok) notify.success(asSuggestion ? 'Folio AI proposed Tracked Suggestions' : 'Folio AI edited the document')
        return ok
      },
    })
    return () => setActiveDoc(null)
  }, [doc, editorReady, title, shareRef, refreshTree, setActiveDoc])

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

  const persistMarkdown = useCallback((markdown: string) => {
    if (!doc) return
    setLiveMarkdown(markdown)
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    setSyncState('saving')
    pendingSaveRef.current = {
      docId: doc.id,
      markdown,
      title: titleRef.current,
      yjsEpoch: doc.yjsEpoch,
      shareRef,
    }
    saveTimerRef.current = setTimeout(() => {
      flushPendingSave()
    }, 650)
  }, [doc, shareRef, flushPendingSave])

  const commitTitle = async () => {
    if (!doc || !doc.capabilities.canWrite) return
    const next = title.trim() || 'Untitled'
    if (next === doc.title) return
    const targetDocId = doc.id
    const targetSpaceId = doc.spaceId
    setSyncState('saving')
    try {
      const updated = await api<DocumentDetail>(docPath(targetDocId), { method: 'PATCH', shareRef, body: { title: next } })
      if (activeDocIdRef.current === targetDocId) {
        setDoc(prev => (prev && prev.id === targetDocId ? updated : prev))
        setSyncState('saved')
      }
      void refreshTree(targetSpaceId).catch(() => undefined)
    } catch (error) {
      if (isAbortError(error)) return
      if (activeDocIdRef.current === targetDocId) {
        setSyncState('error')
        notify.error('Could not save the document title.')
      }
    }
  }

  const toggleFavorite = async () => {
    if (!doc || !session?.user) return
    const targetDocId = doc.id
    const next = !doc.isFavorite
    try {
      await api(`${FAVORITES_PATH}/doc/${targetDocId}`, { method: next ? 'PUT' : 'DELETE' })
      setDoc(prev => (prev && prev.id === targetDocId ? { ...prev, isFavorite: next } : prev))
      notify.success(next ? 'Added to favorites' : 'Removed from favorites')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Failed to update favorite.')
    }
  }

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
    ? <LoadingStatus>Loading attachments…</LoadingStatus>
    : docAttachments === null
      ? <div className="fl-row">Couldn’t load attachments. <Button size="sm" onClick={reloadAttachments}>Retry</Button></div>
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
      notify.success(coverUrl ? 'Cover image updated' : 'Cover image removed')
      reloadAttachments()
    } catch (err) {
      notify.error(err instanceof ApiError ? err.message : 'Failed to update cover image.')
    }
  }, [doc, shareRef, reloadAttachments])

  const pluginSidebarPanels = useHookValue('doc.sidebarPanels', [] as RenderItem[], items => items)

  const moreEntries: MenuEntry[] = doc
    ? [
        { kind: 'item', id: 'ai-inline', label: 'Inline AI Copilot (/ai)', icon: 'sparkles', onSelect: () => editorRef.current?.openInlineAi() },
        { kind: 'item', id: 'find', label: 'Find in document (Ctrl/Cmd+F)', icon: 'search', onSelect: () => editorRef.current?.openFindBar() },
        { kind: 'item', id: 'outline', label: rail === 'outline' ? 'Hide outline' : 'Show outline', icon: 'outline', onSelect: () => setRail(r => (r === 'outline' ? null : 'outline')) },
        { kind: 'item', id: 'files', label: rail === 'files' ? 'Hide attachments' : attachmentsLabel, icon: 'paperclip', onSelect: () => setRail(r => (r === 'files' ? null : 'files')) },
        ...(doc.capabilities.canWrite
          ? [{ kind: 'item' as const, id: 'cover', label: doc.coverUrl ? 'Change cover image' : 'Add cover image', icon: 'image' as const, onSelect: () => setCoverOpen(true) }]
          : []),
        ...(doc.capabilities.canReview
          ? [{ kind: 'item' as const, id: 'history', label: 'Version history', icon: 'history' as const, onSelect: () => setHistoryOpen(true) }]
          : []),
        { kind: 'item', id: 'wide', actionKey: 'editor-width', label: wideCanvas ? 'Standard page width' : 'Wide page width', icon: 'sidebar', onSelect: toggleWideCanvas },
        { kind: 'item', id: 'source', label: sourceMode ? 'Switch to Visual editor' : 'Switch to Markdown source', icon: 'code', onSelect: () => setSourceMode(s => !s) },
        { kind: 'sep', id: 's1' },
        ...allowExport ? [
          { kind: 'item' as const, id: 'export-md', actionKey: documentMenuKey(doc.id), label: 'Export Markdown (.md)', icon: 'download' as const, onSelect: () => exportDocument(doc, 'md', shareRef) },
          { kind: 'item' as const, id: 'export-html', actionKey: documentMenuKey(doc.id), label: 'Export HTML (.html)', icon: 'download' as const, onSelect: () => exportDocument(doc, 'html', shareRef) },
        ] : [],
        ...(doc.capabilities.canDelete
          ? [
              { kind: 'sep' as const, id: 's2' },
              {
                kind: 'item' as const,
                id: 'trash',
                actionKey: documentMenuKey(doc.id),
                label: 'Move to Trash',
                icon: 'trash' as const,
                danger: true,
                onSelect: async () => {
                  const ok = await confirm({
                    title: 'Move to Trash',
                    message: `Move "${doc.title}" (and any nested subpages) to Trash?`,
                    confirmLabel: 'Move to Trash',
                    tone: 'danger',
                  })
                  if (!ok) return
                  await api(docPath(doc.id), { method: 'DELETE' })
                  await refreshTree(doc.spaceId)
                  notify.success('Moved to Trash')
                  navigate('/')
                },
              },
            ]
          : []),
      ]
    : []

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
      {session?.user && (
        <IconButton
          icon="star"
          label={doc.isFavorite ? 'Unstar' : 'Star document'}
          size="sm"
          className="fl-hide-mobile"
          actionKey={favoriteKey(doc.id)}
          onClick={toggleFavorite}
          style={doc.isFavorite ? { color: 'var(--fl-warning)' } : undefined}
        />
      )}
      <span className="fl-hide-mobile"><SyncBadge state={syncState} /></span>
    </div>
  ) : (
    <span className="fl-muted fl-small">Document</span>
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
          ariaLabel="Document mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'editing', label: 'Edit', icon: 'edit', disabled: !doc.capabilities.canWrite },
            { value: 'suggesting', label: 'Suggest', icon: 'suggest', disabled: !doc.capabilities.canSuggest },
            { value: 'viewing', label: 'View', icon: 'eye' },
          ]}
        />
      </span>
      {(doc.capabilities.canShare || doc.capabilities.canManageAccess) && (
        <>
          <span className="fl-topbar__sep" />
          <Button size="sm" variant="primary" icon="share" aria-label="Share document" onClick={() => setShareOpen(true)}>
            <span className="fl-hide-mobile">Share</span>
          </Button>
        </>
      )}
      <span className="fl-topbar__sep" />
      <IconButton
        icon="outline"
        label="Document outline"
        size="sm"
        className="fl-hide-mobile"
        aria-pressed={rail === 'outline'}
        onClick={() => setRail(r => (r === 'outline' ? null : 'outline'))}
      />
      {doc.capabilities.canReview && <>
        <span className="fl-icon-badge">
          <IconButton
            icon="comment"
            label={`Comments (${counts.openComments})`}
            size="sm"
            aria-pressed={rail === 'comments'}
            onClick={() => setRail(r => (r === 'comments' ? null : 'comments'))}
          />
          {counts.openComments > 0 && <span className="fl-icon-badge__count">{counts.openComments}</span>}
        </span>
        <span className="fl-icon-badge fl-hide-mobile">
          <IconButton
            icon="suggest"
            label={`Tracked changes (${counts.suggestions})`}
            size="sm"
            aria-pressed={rail === 'suggestions'}
            onClick={() => setRail(r => (r === 'suggestions' ? null : 'suggestions'))}
          />
          {counts.suggestions > 0 && <span className="fl-icon-badge__count">{counts.suggestions}</span>}
        </span>
      </>}
      <IconButton
        icon="paperclip"
        label={attachmentsLabel}
        size="sm"
        aria-pressed={rail === 'files'}
        onClick={() => setRail(r => (r === 'files' ? null : 'files'))}
      />
      {doc.capabilities.canReview && <IconButton icon="history" label="Version history" size="sm" className="fl-hide-mobile" onClick={() => setHistoryOpen(true)} />}
      <IconButton
        icon="more"
        showSharedBusy
        actionKey={documentMenuKey(doc.id)}
        label="More options"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={Boolean(moreAnchor)}
        onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          setMoreAnchor({ x: rect.left, y: rect.bottom + 6, element: e.currentTarget })
        }}
      />
      <span className="fl-topbar__sep" />
    </>
  ) : null

  if (doc && !doc.capabilities.canReview
    && !doc.capabilities.canWrite && !doc.capabilities.canShare && !doc.capabilities.canManageAccess && !doc.capabilities.canDelete) {
    return <AppFrame activeDocId={docId} topbarLeft={topbarLeft}>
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
              <div className="fl-empty__title">{error ?? 'Document not found'}</div>
              <Button onClick={() => navigate('/')}>Back to Home</Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="fl-studio" data-compact={compactStudio || undefined} {...pagePartsContext(`Document studio: ${title || doc.title}`)}>
          {drop.ui}
          <div
            ref={canvasScrollRef}
            className="fl-studio__canvas-scroll"
            {...drop.dragProps(acceptsFiles)}
            onDropCapture={event => drop.receive(event, acceptsFiles ? point => {
              const accept = editorRef.current?.prepareFileDrop(point)
              return accept ? { label: uploadDestination, accept } : null
            } : null)}
          >
            <div
              className={`fl-studio__doc ${wideCanvas ? 'fl-studio__doc--wide' : ''}`}
              {...pageDataContext(`Document: ${title || doc.title}`, docContextKey)}
            >
              {doc.coverUrl && (
                <div className="fl-doc-cover">
                  <img
                    src={attachmentHref(doc.coverUrl, shareRef)}
                    alt={`${title || doc.title} cover`}
                    draggable={false}
                  />
                  {doc.capabilities.canWrite && (
                    <div className="fl-doc-cover__actions">
                      <Button size="sm" icon="image" onClick={() => setCoverOpen(true)}>Change cover</Button>
                      <Button size="sm" variant="danger" icon="trash" actionKey={coverKey} onClick={() => updateCover(null)}>Remove</Button>
                    </div>
                  )}
                </div>
              )}

              <textarea
                ref={titleInputRef}
                rows={1}
                className="fl-studio__title-input"
                aria-label="Document title"
                value={title}
                readOnly={!editorReady || !doc.capabilities.canWrite}
                placeholder="Untitled document"
                onChange={e => setTitle(e.target.value.replace(/\r?\n/g, ' '))}
                onBlur={() => void commitTitle()}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    ;(e.target as HTMLTextAreaElement).blur()
                  }
                }}
              />

              <div className="fl-studio__meta">
                <span>Owner: <strong>{doc.ownerName}</strong></span>
                <span>Updated {formatRelativeTime(doc.updatedAt)} by {doc.updatedByName}</span>
                <span>{liveWordCount} words</span>
                {mode !== 'editing' && (
                  <Badge tone={mode === 'suggesting' ? 'warning' : 'neutral'}>
                    {mode === 'suggesting' ? 'Suggesting · changes are tracked' : 'Read-only'}
                  </Badge>
                )}
                {doc.capabilities.canReview && wsStatus === 'disconnected' && <Badge tone="warning">Offline · reconnecting…</Badge>}
                {doc.capabilities.canReview && wsStatus === 'connected' && peers.length > 0 && <Badge tone="success">{peers.length + 1} live</Badge>}
                <button
                  type="button"
                  className="fl-btn fl-btn--sm fl-btn--ghost"
                  style={{ marginLeft: 'auto' }}
                  disabled={!editorReady}
                  onClick={() => setSourceMode(s => !s)}
                >
                  <Icon name="code" size={14} /> {sourceMode ? 'Visual' : 'Source'}
                </button>
              </div>

              <ErrorBoundary label="editor">
                {!editorReady && <DocumentLoading retry={loadDocument} />}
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
                  canWrite={doc.capabilities.canWrite}
                  canReview={doc.capabilities.canReview}
                  canComment={doc.capabilities.canComment}
                  canSuggest={doc.capabilities.canSuggest}
                  onSaveMarkdown={persistMarkdown}
                  onPeersChange={setPeers}
                  onWsStatusChange={setWsStatus}
                  onHeadingsChange={setHeadings}
                  onCountsChange={setCounts}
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
            {...(rail === 'outline' ? pageDataContext(`Outline of ${title || doc.title}`, outlineContextKey) : {})}
          >
            <div className="fl-studio__rail-head">
              <span>
                {rail === 'outline'
                  ? 'Outline'
                  : rail === 'comments'
                    ? `Comments (${counts.openComments})`
                    : rail === 'files'
                      ? attachmentsLabel
                      : `Tracked Changes (${counts.suggestions})`}
              </span>
              <IconButton icon="close" label="Close panel" size="sm" onClick={() => setRail(null)} />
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
                      notify.success('Attachment uploaded')
                      reloadAttachments()
                    }}
                  />
                )}

                {!docAttachments ? attachmentsStatus : docAttachments.length === 0 ? (
                  <p className="fl-muted fl-small" style={{ textAlign: 'center', padding: '16px 8px' }}>
                    No attachments on this document yet.
                  </p>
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
                              title="Open in new tab"
                              aria-label={`Open ${item.filename}`}
                            >
                              <Icon name="externalLink" size={14} />
                            </a>
                            <a
                              href={dlHref}
                              download={item.filename}
                              className="fl-icon-btn fl-icon-btn--sm"
                              title="Download"
                              aria-label={`Download ${item.filename}`}
                            >
                              <Icon name="download" size={14} />
                            </a>
                            {doc.capabilities.canWrite && mode === 'editing' && (
                              <IconButton
                                icon="plus"
                                size="sm"
                                label={`Insert ${item.filename} into document`}
                                onClick={() => {
                                  editorRef.current?.insertAttachment({ url: item.url, name: item.filename, kind: item.kind })
                                  notify.success(`Inserted ${item.filename}`)
                                }}
                              />
                            )}
                            {doc.capabilities.canWrite && (
                              <IconButton
                                icon="trash"
                                size="sm"
                                label={`Delete ${item.filename}`}
                                onClick={async () => {
                                  const ok = await confirm({
                                    title: 'Delete attachment',
                                    message: `Permanently delete "${item.filename}"? Any Markdown links referencing it will stop loading.`,
                                    confirmLabel: 'Delete',
                                    tone: 'danger',
                                  })
                                  if (!ok) return
                                  try {
                                    await deleteAttachment(item.id, { shareRef })
                                    if (doc.coverUrl === item.url) {
                                      setDoc(prev => (prev ? { ...prev, coverUrl: null } : prev))
                                    }
                                    notify.success(`Deleted ${item.filename}`)
                                    reloadAttachments()
                                  } catch (err) {
                                    notify.error(err instanceof ApiError ? err.message : 'Could not delete attachment.')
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="fl-faint" style={{ fontSize: '0.76rem' }}>Overlap:</span>
                  <select
                    aria-label="Highlight overlap policy"
                    className="fl-select fl-select--sm"
                    value={overlapPolicy}
                    onChange={e => {
                      const p = e.target.value as OverlappingHighlightPolicy
                      setOverlapPolicy(p)
                      editorRef.current?.setOverlapPolicy(p)
                    }}
                  >
                    <option value="allow">Allow overlapping</option>
                    <option value="merge">Merge overlapping</option>
                    <option value="deleteOverlappedHighlight">Replace existing</option>
                    <option value="dontCreateNewHighlight">Block overlap</option>
                  </select>
                </div>
                <div ref={setCommentsEl} />
              </div>

              <div
                hidden={rail !== 'suggestions'}
                data-readonly-suggestions={!doc.capabilities.canWrite || undefined}
                style={{ display: rail === 'suggestions' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}
              >
                {doc.capabilities.canWrite && counts.suggestions > 0 && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button size="sm" variant="primary" icon="check" onClick={() => editorRef.current?.acceptAllSuggestions()}>
                      Accept all
                    </Button>
                    <Button size="sm" variant="danger" icon="close" onClick={() => editorRef.current?.rejectAllSuggestions()}>
                      Reject all
                    </Button>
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

      <FloatingMenu
        anchor={moreAnchor}
        entries={moreEntries}
        onClose={() => setMoreAnchor(null)}
      />

      {doc && (
        <>
          <ShareModal
            key={`share-${doc.id}`}
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            documentId={doc.id}
            documentTitle={title || doc.title}
            canShare={doc.capabilities.canShare}
            canManageAccess={doc.capabilities.canManageAccess}
          />
          <VersionHistoryDrawer
            key={`versions-${doc.id}`}
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            documentId={doc.id}
            currentMarkdown={liveMarkdown}
            currentTitle={title || doc.title}
            shareRef={shareRef}
            canWrite={Boolean(session?.user) && doc.capabilities.canWrite}
            canRestore={Boolean(session?.user) && doc.capabilities.canRestoreVersion}
            onRestored={() => void loadDocument()}
          />
          <Modal
            open={coverOpen}
            onClose={() => setCoverOpen(false)}
            title={doc.coverUrl ? 'Change Cover Image' : 'Add Cover Image'}
            footer={
              <>
                {doc.coverUrl && (
                  <Button
                    variant="danger"
                    icon="trash"
                    actionKey={coverKey} onClick={() => updateCover(null)}
                    style={{ marginRight: 'auto' }}
                  >
                    Remove Cover
                  </Button>
                )}
                <Button onClick={() => setCoverOpen(false)}>Close</Button>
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
