import { Fragment, useCallback, useEffect, useImperativeHandle, useRef, useState, type ChangeEvent, type Ref } from 'react'
import { diffLines } from 'diff'
import {
  createEditor,
  type CreateEditorOptions,
  type MarkdownEditor,
  type MarkdownEditorAssetUploadSnapshot,
} from 'markora'
import {
  Awareness,
  createCollabExtension,
  createWebSocketSync,
  createYjsCommentsSync,
  pickCollabColor,
  Y,
  type CollabPeer,
} from 'markora/collab'
import {
  createCommentsExtension,
  createCommentsPanel,
  type CommentsPanelHandle,
  type OverlappingHighlightPolicy,
  type SerializedCommentThread,
} from 'markora/comments'
import {
  Decoration,
  DecorationSet,
  defineMarkdownEditorExtension,
  MARKORA_EXTENSION_API_VERSION,
  Plugin,
  PluginKey,
  TextSelection,
} from 'markora/extension-api'
import { createMentionsExtension, type MentionItem } from 'markora/mentions'
import {
  createSuggestionsExtension,
  createSuggestionsPanel,
} from 'markora/suggestions'
import 'markora/styles.css'
import 'markora/collab.css'
import 'markora/comments.css'
import 'markora/suggestions.css'
import 'markora/mentions.css'
import { PEOPLE_PATH, type PersonLookupItem } from '#shared/access.ts'
import { useSession } from '../session/SessionProvider.tsx'
import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_IMAGE_ACCEPT,
  ATTACHMENT_MAX_FILES,
  ATTACHMENT_VIDEO_ACCEPT,
  type AttachmentKind,
} from '#shared/attachments.ts'
import { docCommentsPath, type CommentThreadView } from '#shared/documents.ts'
import { applyPatch } from '#shared/textPatch.ts'
import { api } from '../api.ts'
import { ImageLightbox, type LightboxImage } from '../components/ImageLightbox.tsx'
import {
  appendShareToken,
  attachmentDownloadHref,
  extractAttachmentIdFromHref,
  getCachedAttachmentMeta,
  loadAttachmentMeta,
  primeAttachmentMeta,
  uploadAttachment,
} from '../lib/attachments.ts'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { changedBlocks, revealChanged } from '../lib/reveal.ts'
import { cx } from '../lib/utils.ts'
import { hasHooks, runHook, useHookValue } from '../plugins/registry.ts'
import type { RenderItem } from '../plugins/types.ts'
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { createFolioAttachmentExtension } from './attachmentExtension.ts'
import { InlineAICopilot } from './InlineAICopilot.tsx'
import { createFolioMarkoraUi } from './markoraUi.ts'

export type EditorMode = 'editing' | 'suggesting' | 'viewing'
export type CollabWsStatus = 'connecting' | 'connected' | 'disconnected'

interface FindHighlightState {
  matches: ReadonlyArray<{ from: number; to: number }>
  activeIndex: number
}

const findHighlightKey = new PluginKey<FindHighlightState>('folio-find-highlight')

function createFindHighlightExtension() {
  return defineMarkdownEditorExtension({
    name: 'folio-find-highlight',
    version: '1.0.0',
    compatibility: { extensionApi: MARKORA_EXTENSION_API_VERSION, markora: '^0.1.0' },
    createRuntime: () => ({
      plugins: [
        {
          id: 'find-highlight',
          create: () => new Plugin<FindHighlightState>({
            key: findHighlightKey,
            state: {
              init: () => ({ matches: [], activeIndex: -1 }),
              apply(tr, prev) {
                const meta = tr.getMeta(findHighlightKey) as FindHighlightState | undefined
                if (meta) return meta
                if (!tr.docChanged || prev.matches.length === 0) return prev
                return {
                  activeIndex: prev.activeIndex,
                  matches: prev.matches
                    .map(m => ({ from: tr.mapping.map(m.from), to: tr.mapping.map(m.to) }))
                    .filter(m => m.to > m.from),
                }
              },
            },
            props: {
              decorations(state) {
                const cur = findHighlightKey.getState(state)
                if (!cur || cur.matches.length === 0) return DecorationSet.empty
                const maxPos = state.doc.content.size
                const decos = cur.matches
                  .filter(m => m.from >= 0 && m.to <= maxPos && m.to > m.from)
                  .map((m, idx) =>
                    Decoration.inline(m.from, m.to, {
                      class: idx === cur.activeIndex ? 'fl-find-match fl-find-match--active' : 'fl-find-match',
                    }),
                  )
                return DecorationSet.create(state.doc, decos)
              },
            },
          }),
        },
      ],
    }),
  })
}

export interface OutlineHeading {
  pos: number
  level: number
  text: string
}

export interface FolioEditorHandle {
  getMarkdown(): string
  setMarkdown(markdown: string): void
  jumpToHeading(pos: number): void
  focusComment(threadId: string): void
  applyAiPatch(patch: string, asSuggestion: boolean): boolean
  acceptAllSuggestions(): void
  rejectAllSuggestions(): void
  setOverlapPolicy(policy: OverlappingHighlightPolicy): void
  openInlineAi(): void
  openFindBar(): void
  prepareFileDrop(point: { left: number; top: number }): ((files: File[]) => void) | null
  insertAttachment(input: { url: string; name: string; kind: AttachmentKind }): void
  flush(): void
}

interface ToolbarState {
  bold: boolean
  italic: boolean
  strike: boolean
  code: boolean
  link: boolean
  h1: boolean
  h2: boolean
  h3: boolean
  bulletList: boolean
  orderedList: boolean
  taskList: boolean
  blockquote: boolean
  codeBlock: boolean
  table: boolean
  canUndo: boolean
  canRedo: boolean
}

const EMPTY_TOOLBAR: ToolbarState = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: false,
  h1: false,
  h2: false,
  h3: false,
  bulletList: false,
  orderedList: false,
  taskList: false,
  blockquote: false,
  codeBlock: false,
  table: false,
  canUndo: false,
  canRedo: false,
}

function readToolbarState(editor: MarkdownEditor): ToolbarState {
  const { isActive, can } = editor.state
  return {
    bold: isActive.mark('strong'),
    italic: isActive.mark('em'),
    strike: isActive.mark('strike'),
    code: isActive.mark('code'),
    link: isActive.mark('link'),
    h1: isActive.heading(1),
    h2: isActive.heading(2),
    h3: isActive.heading(3),
    bulletList: isActive.bulletList(),
    orderedList: isActive.orderedList(),
    taskList: isActive.taskList(),
    blockquote: isActive.blockquote(),
    codeBlock: isActive.codeBlock(),
    table: isActive.table(),
    canUndo: can.undo(),
    canRedo: can.redo(),
  }
}

function normalizeHrefForMatch(raw: string): string {
  try {
    return new URL(raw, window.location.href).href
  } catch {
    return raw
  }
}

function collectGalleryImages(
  host: HTMLElement | null,
  clicked: { url: string; alt?: string | null },
): { images: LightboxImage[]; index: number } {
  const imgs: LightboxImage[] = []
  let activeIndex = -1
  const clickedHref = normalizeHrefForMatch(clicked.url)
  if (host) {
    const nodes = host.querySelectorAll<HTMLImageElement>('.ProseMirror .mdw-image[data-mdw-image-state="loaded"] .mdw-image-frame > img')
    nodes.forEach(img => {
      const src = img.currentSrc || img.src
      if (!src) return
      const name = img.alt?.trim() || src.split('/').pop()?.split('?')[0] || 'Image'
      if (
        activeIndex < 0
        && (normalizeHrefForMatch(src) === clickedHref || normalizeHrefForMatch(img.getAttribute('src') ?? '') === clickedHref)
      ) {
        activeIndex = imgs.length
      }
      imgs.push({ src, name, alt: img.alt || name })
    })
  }
  if (activeIndex < 0) {
    const name = clicked.alt?.trim() || clicked.url.split('/').pop()?.split('?')[0] || 'Image'
    activeIndex = imgs.length
    imgs.push({ src: clicked.url, name, alt: name })
  }
  return { images: imgs, index: activeIndex }
}

export function FolioEditor({
  ref,
  documentId,
  documentTitle,
  yjsEpoch,
  initialMarkdown,
  shareToken,
  sharePassword,
  currentUser,
  mode,
  sourceMode,
  commentsContainer,
  suggestionsContainer,
  canWrite,
  canComment,
  canSuggest,
  onSaveMarkdown,
  onPeersChange,
  onWsStatusChange,
  onHeadingsChange,
  onCountsChange,
  onEpochResync,
  onRequestOpenComments,
  onAttachmentUploaded,
}: {
  ref?: Ref<FolioEditorHandle>
  documentId: string
  documentTitle: string
  yjsEpoch: number
  initialMarkdown: string
  shareToken?: string
  sharePassword?: string
  currentUser: { id?: string; name: string; username: string; avatar?: string }
  mode: EditorMode
  sourceMode: boolean
  commentsContainer: HTMLDivElement | null
  suggestionsContainer: HTMLDivElement | null
  canWrite: boolean
  canComment: boolean
  canSuggest: boolean
  onSaveMarkdown: (markdown: string) => void
  onPeersChange: (peers: readonly CollabPeer[]) => void
  onWsStatusChange?: (status: CollabWsStatus) => void
  onHeadingsChange: (headings: OutlineHeading[]) => void
  onCountsChange: (counts: { openComments: number; suggestions: number }) => void
  onEpochResync: () => void
  onRequestOpenComments?: () => void
  onAttachmentUploaded?: () => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const sourceAreaRef = useRef<HTMLTextAreaElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadKindByFileRef = useRef(new WeakMap<File, AttachmentKind>())
  const editorRef = useRef<MarkdownEditor | null>(null)
  const openLinkFnRef = useRef<((view: MarkdownEditor['view']) => void) | null>(null)
  const commentsExtRef = useRef<ReturnType<typeof createCommentsExtension> | null>(null)
  const commentsPanelRef = useRef<CommentsPanelHandle | null>(null)
  const suggestionsExtRef = useRef<ReturnType<typeof createSuggestionsExtension> | null>(null)
  const attachmentsExtRef = useRef<ReturnType<typeof createFolioAttachmentExtension> | null>(null)
  const collabExtRef = useRef<ReturnType<typeof createCollabExtension> | null>(null)

  const onSaveRef = useRef(onSaveMarkdown)
  const onPeersRef = useRef(onPeersChange)
  const onWsStatusRef = useRef(onWsStatusChange)
  const onHeadingsRef = useRef(onHeadingsChange)
  const onCountsRef = useRef(onCountsChange)
  const onEpochResyncRef = useRef(onEpochResync)
  const onOpenCommentsRef = useRef(onRequestOpenComments)
  const onAttachmentUploadedRef = useRef(onAttachmentUploaded)
  const userRef = useRef(currentUser)
  const sourceModeRef = useRef(sourceMode)
  const modeRef = useRef(mode)

  useEffect(() => {
    onSaveRef.current = onSaveMarkdown
    onPeersRef.current = onPeersChange
    onWsStatusRef.current = onWsStatusChange
    onHeadingsRef.current = onHeadingsChange
    onCountsRef.current = onCountsChange
    onEpochResyncRef.current = onEpochResync
    onOpenCommentsRef.current = onRequestOpenComments
    onAttachmentUploadedRef.current = onAttachmentUploaded
    userRef.current = currentUser
    sourceModeRef.current = sourceMode
    modeRef.current = mode
  })

  const [rawSource, setRawSource] = useState(initialMarkdown)
  const [toolbar, setToolbar] = useState<ToolbarState>(EMPTY_TOOLBAR)
  const [floatingRect, setFloatingRect] = useState<{ top: number; left: number; text: string; from: number; to: number } | null>(null)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiSelection, setAiSelection] = useState<{ text: string; from: number; to: number }>({ text: '', from: 0, to: 0 })
  const [activeUploads, setActiveUploads] = useState<readonly MarkdownEditorAssetUploadSnapshot[]>([])
  const [uploadAlert, setUploadAlert] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number | null }>({ images: [], index: null })
  const pluginToolbarActions = useHookValue('editor.toolbarActions', [] as RenderItem[], items => items)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCaseSensitive, setFindCaseSensitive] = useState(false)
  const [replaceQuery, setReplaceQuery] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const [findMatches, setFindMatches] = useState<Array<{ from: number; to: number }>>([])
  const [findIdx, setFindIdx] = useState(0)

  const extractOutline = useCallback((editor: MarkdownEditor) => {
    const list: OutlineHeading[] = []
    editor.view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading') {
        const text = node.textContent.trim()
        if (text) list.push({ pos, level: Number(node.attrs.level ?? 1), text })
      }
      return true
    })
    onHeadingsRef.current(list)
  }, [])

  const canLookupPeople = useSession().canGlobal('people.read')
  const fetchMentions = useCallback(async (query: string): Promise<MentionItem[]> => {
    if (!canLookupPeople) return []
    try {
      const res = await api<{ items: PersonLookupItem[] }>(`${PEOPLE_PATH}?q=${encodeURIComponent(query)}`)
      return res.items.map(item => ({
        id: item.id,
        handle: item.handle,
        label: item.name,
        description: item.subtitle,
        color: pickCollabColor(item.handle),
        avatarUrl: item.avatar,
      }))
    } catch {
      return []
    }
  }, [canLookupPeople])

  const updateFloatingPosition = useCallback((editor: MarkdownEditor) => {
    const sel = editor.view.state.selection
    if (sel.empty) {
      setFloatingRect(null)
      return
    }
    const text = editor.view.state.doc.textBetween(sel.from, sel.to, '\n').trim()
    if (!text) {
      setFloatingRect(null)
      return
    }
    try {
      const start = editor.view.coordsAtPos(sel.from)
      const end = editor.view.coordsAtPos(sel.to)
      const barWidth = 280
      const barHeight = 38
      const left = Math.max(12, Math.min(window.innerWidth - barWidth - 12, (start.left + end.right) / 2 - barWidth / 2))
      // Flip below selection when too close to the top bar.
      const aboveTop = start.top - barHeight - 8
      const top = aboveTop >= 58 ? aboveTop : Math.min(window.innerHeight - barHeight - 12, end.bottom + 8)
      setFloatingRect({ top, left, text, from: sel.from, to: sel.to })
    } catch {
      setFloatingRect(null)
    }
  }, [])

  // Mount Markora + Yjs Collab + Comments + Suggestions + Mentions once per document/epoch
  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    const doc = new Y.Doc()
    const awareness = new Awareness(doc)
    const userColor = pickCollabColor(userRef.current.username || userRef.current.name)

    const collab = createCollabExtension({
      doc,
      awareness,
      user: {
        id: userRef.current.id,
        name: userRef.current.name,
        color: userColor,
        avatar: userRef.current.avatar,
      },
      cursors: { labelBehavior: 'auto', showCodeBlockCursors: true },
      onPeersChange: peers => onPeersRef.current(peers),
    })

    let commentSyncTimer: ReturnType<typeof setTimeout> | null = null
    let pendingCommentPayload: Array<{
      id: string
      quoteText: string
      anchor: Record<string, unknown>
      color: string
      status: 'open' | 'resolved'
      messages: Array<{ id: string; authorName: string; authorColor?: string; body: string }>
    }> | null = null
    let commentsHydrated = false

    const flushCommentSync = () => {
      if (commentSyncTimer) {
        clearTimeout(commentSyncTimer)
        commentSyncTimer = null
      }
      const payload = pendingCommentPayload
      if (!payload) return
      pendingCommentPayload = null
      const qs = new URLSearchParams()
      if (shareToken) qs.set('shareToken', shareToken)
      const headers: Record<string, string> = {}
      if (sharePassword) headers['X-Share-Password'] = sharePassword
      void api(`${docCommentsPath(documentId)}/sync${qs.toString() ? `?${qs.toString()}` : ''}`, {
        method: 'PUT',
        headers,
        body: { threads: payload },
      }).catch(err => {
        notify.error(err instanceof Error ? err.message : 'Failed to sync comments.')
      })
    }

    const comments = createCommentsExtension({
      currentUser: () => ({ id: userRef.current.id, name: userRef.current.name, color: userColor }),
      allowInReadOnly: canComment,
      // Disable Markora's duplicate floating selection pill so Folio's unified toolbar never collides.
      selectionAction: false,
      mentions: fetchMentions,
      onHighlightClick: () => {
        onOpenCommentsRef.current?.()
      },
      onRequestCreateComment: selection => {
        onOpenCommentsRef.current?.()
        requestAnimationFrame(() => commentsPanelRef.current?.openComposer(selection))
      },
      onThreadsChange: threads => {
        const openCount = threads.filter(t => t.status === 'open').length
        const sugCount = editorRef.current?.extensions.get(suggestions).state.getSuggestions().length ?? 0
        onCountsRef.current({ openComments: openCount, suggestions: sugCount })

        if (!canComment || !commentsHydrated) return
        pendingCommentPayload = threads.map(t => ({
          id: t.id,
          quoteText: t.quote.text,
          anchor: { from: t.from, to: t.to, quote: t.quote } as Record<string, unknown>,
          color: t.color,
          status: t.status,
          messages: t.comments.map(c => ({
            id: c.id,
            authorName: c.author.name,
            authorColor: c.author.color,
            body: c.body,
          })),
        }))
        if (commentSyncTimer) clearTimeout(commentSyncTimer)
        commentSyncTimer = setTimeout(flushCommentSync, 900)
      },
    })

    const suggestions = createSuggestionsExtension({
      initialMode: mode === 'suggesting' ? 'suggesting' : 'editing',
      currentUser: () => ({ id: userRef.current.id, name: userRef.current.name, color: userColor }),
      markdownMode: 'original',
      // Only document editors (`canWrite`) get Accept/Reject popovers on suggestions.
      popover: canWrite,
      onSuggestionsChange: list => {
        const openCount = editorRef.current?.extensions.get(comments).state.getThreads({ status: 'open' }).length ?? 0
        onCountsRef.current({ openComments: openCount, suggestions: list.length })
      },
    })

    const mentions = createMentionsExtension({
      items: fetchMentions,
    })

    const attachments = createFolioAttachmentExtension({
      allowVideoPlayer: true,
      resolveHref: url => appendShareToken(url, shareToken),
      resolveDownloadHref: url => attachmentDownloadHref(url, shareToken),
      extractAttachmentId: extractAttachmentIdFromHref,
      getCachedMeta: getCachedAttachmentMeta,
      loadMeta: id => loadAttachmentMeta(id, { shareToken, sharePassword }),
    })

    const findHighlight = createFindHighlightExtension()
    const markoraUi = createFolioMarkoraUi()
    openLinkFnRef.current = markoraUi.openLinkAtSelection

    collabExtRef.current = collab
    commentsExtRef.current = comments
    suggestionsExtRef.current = suggestions
    attachmentsExtRef.current = attachments

    const baseOptions: CreateEditorOptions = {
      element: el,
      ariaLabel: documentTitle || 'Document editor',
      editable: mode !== 'viewing' && (canWrite || canSuggest),
      placeholder: 'Start writing Markdown, type "/" for commands or "/ai" for AI copilot…',
      ui: markoraUi.ui,
      callouts: true,
      virtualization: true,
      typing: {
        autoPairs: ['parentheses', 'square-brackets', 'braces', 'double-quotes', 'inline-code'],
        wrapSelection: true,
      },
      slashCommands: {
        extraItems: [
          {
            id: 'folio-ai',
            label: 'Ask AI Copilot',
            description: 'Draft, summarize, polish, or translate with AI',
            group: 'AI',
            keywords: ['ai', 'ask', 'copilot', 'write', 'translate', 'summarize'],
            run: ({ editor }) => {
              const { from, to } = editor.view.state.selection
              setAiSelection({ text: '', from, to })
              setAiOpen(true)
            },
          },
          ...(canWrite
            ? [
                {
                  id: 'folio-upload-image',
                  label: 'Upload Image',
                  description: 'Insert a PNG, JPEG, WebP, GIF, or AVIF image',
                  group: 'Media & Files',
                  keywords: ['image', 'photo', 'picture', 'upload', 'screenshot'],
                  run: () => {
                    imageInputRef.current?.click()
                  },
                },
                {
                  id: 'folio-upload-video',
                  label: 'Upload Video',
                  description: 'Embed an inline MP4, WebM, Ogg, or MOV video player',
                  group: 'Media & Files',
                  keywords: ['video', 'movie', 'clip', 'mp4', 'webm', 'upload'],
                  run: () => {
                    videoInputRef.current?.click()
                  },
                },
                {
                  id: 'folio-upload-file',
                  label: 'Attach File / HTML',
                  description: 'Upload a PDF, interactive HTML page, archive, or document',
                  group: 'Media & Files',
                  keywords: ['file', 'attachment', 'pdf', 'html', 'zip', 'upload'],
                  run: () => {
                    fileInputRef.current?.click()
                  },
                },
              ]
            : []),
        ],
      },
      extensions: [collab, comments, suggestions, mentions, attachments, findHighlight],
      resources: {
        links: { target: '_blank' },
        resolveUrl: ({ url }) => appendShareToken(url, shareToken),
        onClick(request) {
          if (request.kind !== 'image' || request.loadState !== 'loaded') return false
          const isViewing = modeRef.current === 'viewing' || !canWrite
          if (!isViewing && !(request.event.metaKey || request.event.ctrlKey)) return false
          const gallery = collectGalleryImages(hostRef.current, { url: request.url, alt: request.label || request.title })
          setLightbox(gallery)
          return true
        },
        assets: {
          allowedMimeTypes: ['*/*'],
          maxFileBytes: ATTACHMENT_FILE_MAX_BYTES,
          maxFiles: ATTACHMENT_MAX_FILES,
          async upload({ file, source, signal, reportProgress }) {
            // Drops are intercepted by the canvas and resubmitted as approved host uploads.
            if (source === 'drop') throw new Error('Drop files on the document to review them first.')
            const forcedKind = source === 'upload' ? uploadKindByFileRef.current.get(file) : undefined
            const uploaded = await uploadAttachment(file, {
              kind: forcedKind,
              documentId,
              shareToken,
              sharePassword,
              signal,
              onProgress: reportProgress,
            })
            primeAttachmentMeta(uploaded, documentId)
            onAttachmentUploadedRef.current?.()
            return uploaded.kind === 'image'
              ? { kind: 'image', url: uploaded.url, alt: uploaded.filename }
              : { kind: 'link', url: uploaded.url, label: uploaded.filename }
          },
        },
      },
      onChange: (md, context) => {
        const isRemoteCollab = context.origin.startsWith('extension:markora-collab')
        if (!sourceModeRef.current || !isRemoteCollab) {
          setRawSource(md)
        }
        // Only persist local edits — never trigger N-way write amplification on remote Yjs syncs.
        if (canWrite && !isRemoteCollab) onSaveRef.current(md)
      },
    }

    const finalOptions = hasHooks('editor.configure')
      ? runHook('editor.configure', { documentId, options: baseOptions }, i => i.options)
      : baseOptions

    const editor = createEditor(finalOptions)
    editorRef.current = editor

    const commentsSync = createYjsCommentsSync(doc, editor, comments)

    // Hydrate persisted PostgreSQL comments once after initial Yjs sync so REST/MCP/post-restore comments aren't lost.
    async function hydratePersistedComments() {
      if (commentsHydrated || editor.isDestroyed) return
      try {
        const qs = new URLSearchParams()
        if (shareToken) qs.set('shareToken', shareToken)
        const headers: Record<string, string> = {}
        if (sharePassword) headers['X-Share-Password'] = sharePassword
        const res = await api<{ threads: CommentThreadView[] }>(
          `${docCommentsPath(documentId)}${qs.toString() ? `?${qs.toString()}` : ''}`,
          { headers },
        )
        if (editor.isDestroyed) return
        const existingIds = new Set(editor.extensions.get(comments).state.getThreads({ status: 'all' }).map(t => t.id))
        const missing: SerializedCommentThread[] = res.threads
          .filter(t => !existingIds.has(t.id))
          .map(t => {
            const anchorObj = (t.anchor ?? {}) as { from?: number; to?: number; quote?: { text?: string; textBefore?: string; textAfter?: string } }
            return {
              id: t.id,
              quote: {
                text: anchorObj.quote?.text ?? t.quoteText,
                textBefore: anchorObj.quote?.textBefore ?? '',
                textAfter: anchorObj.quote?.textAfter ?? '',
              },
              from: typeof anchorObj.from === 'number' ? anchorObj.from : undefined,
              to: typeof anchorObj.to === 'number' ? anchorObj.to : undefined,
              color: t.color,
              status: t.status,
              comments: t.messages.map(m => ({
                id: m.id,
                author: { id: m.authorId ?? undefined, name: m.authorName, color: m.authorColor },
                body: m.body,
                createdAt: Date.parse(m.createdAt) || Date.now(),
              })),
              createdAt: Date.parse(t.createdAt) || Date.now(),
              updatedAt: Date.parse(t.updatedAt) || Date.now(),
            }
          })
        if (missing.length > 0) {
          editor.extensions.get(comments).commands.loadThreads([
            ...editor.extensions.get(comments).state.serializeThreads(),
            ...missing,
          ])
        }
      } catch {
        // Non-fatal: Yjs room comments remain live
      } finally {
        commentsHydrated = true
      }
    }

    // Connect authenticated Yjs WebSocket with epoch verification and terminal handling for 4001/4003.
    // Password-protected share links authenticate via the HttpOnly share-unlock cookie set on resolve (never in URL).
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = new URL(`${wsProto}//${window.location.host}${withBase(`/ws/docs/${encodeURIComponent(documentId)}`)}`)
    wsUrl.searchParams.set('epoch', String(yjsEpoch))
    if (shareToken) wsUrl.searchParams.set('shareToken', shareToken)
    onWsStatusRef.current?.('connecting')

    let wsHandle: ReturnType<typeof createWebSocketSync> | null = null
    let seeded = false
    let resyncing = false

    const EpochAwareWebSocket = class extends globalThis.WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        this.addEventListener('close', event => {
          if ((event.code === 4001 || event.code === 4003) && !resyncing) {
            resyncing = true
            // Destroy sync transport immediately so stale Y.Doc NEVER reconnects over a restored version!
            wsHandle?.destroy()
            if (event.code === 4001) {
              notify.info('Document was updated — reloading latest version…')
              onEpochResyncRef.current()
            } else {
              notify.error('Your access to this document changed.')
              onEpochResyncRef.current()
            }
          }
        })
      }
    }

    const ws = createWebSocketSync(doc, awareness, wsUrl.href, {
      WebSocket: EpochAwareWebSocket as unknown as typeof WebSocket,
      onSynced(synced) {
        if (synced && !seeded && !editor.isDestroyed) {
          seeded = true
          if (initialMarkdown) {
            editor.extensions.get(collab).commands.seedFromMarkdown(initialMarkdown, { force: false })
          }
          extractOutline(editor)
          setToolbar(readToolbarState(editor))
          void hydratePersistedComments()
        }
      },
      onStatusChange(status) {
        onWsStatusRef.current?.(status)
        // Only seed offline fallback if WS explicitly fails/disconnects before first sync (no 900ms race timer!)
        if (status === 'disconnected' && !seeded && !resyncing && !editor.isDestroyed) {
          seeded = true
          if (initialMarkdown) {
            editor.extensions.get(collab).commands.seedFromMarkdown(initialMarkdown, { force: false })
          }
          extractOutline(editor)
          setToolbar(readToolbarState(editor))
          void hydratePersistedComments()
        }
      },
    })
    wsHandle = ws

    // Flush Markora's quiet-debounce edits immediately when focus leaves the editor.
    const onFocusOut = () => {
      if (!editor.isDestroyed) editor.flushChange()
    }
    el.addEventListener('focusout', onFocusOut)

    const unsubUpdate = editor.subscribe('update', () => {
      extractOutline(editor)
      setToolbar(readToolbarState(editor))
    })

    const unsubSel = editor.subscribe('selection', () => {
      setToolbar(readToolbarState(editor))
      updateFloatingPosition(editor)
    })

    let blurTimer: ReturnType<typeof setTimeout> | null = null
    const unsubBlur = editor.subscribe('blur', () => {
      if (blurTimer) clearTimeout(blurTimer)
      blurTimer = setTimeout(() => setFloatingRect(null), 160)
    })

    const unsubAsset = editor.subscribe('asset', event => {
      const uploads = editor.assets.getUploads().filter(item => item.status === 'uploading' || item.status === 'failed')
      setActiveUploads(uploads)
      if (event.reason === 'started' || event.reason === 'retried' || event.reason === 'completed') {
        setUploadAlert(null)
      } else if (event.reason === 'rejected' && event.upload.error) {
        const name = event.upload.file.name || 'file'
        switch (event.upload.error.code) {
          case 'too-many-files':
            setUploadAlert(`You can upload at most ${ATTACHMENT_MAX_FILES} files at once.`)
            break
          case 'file-too-large':
            setUploadAlert(`"${name}" exceeds the inline upload size limit (${Math.round(ATTACHMENT_FILE_MAX_BYTES / (1024 * 1024))} MB). Use the Attachments panel for files up to 500 MB.`)
            break
          default:
            setUploadAlert(event.upload.error.message || `Could not upload "${name}".`)
            break
        }
      }
    })

    const unsubError = editor.subscribe('error', err => {
      const detail = err.error instanceof Error ? err.error.message : err.code
      notify.error(detail || 'Editor error')
    })

    const onScrollOrResize = () => {
      if (!editor.isDestroyed) updateFloatingPosition(editor)
    }
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)

    return () => {
      flushCommentSync()
      if (blurTimer) clearTimeout(blurTimer)
      el.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
      if (!editor.isDestroyed) editor.flushChange()
      unsubUpdate()
      unsubSel()
      unsubBlur()
      unsubAsset()
      unsubError()
      commentsSync.destroy()
      ws.destroy()
      editor.destroy()
      awareness.destroy()
      doc.destroy()
      editorRef.current = null
    }
    // Remount cleanly only when switching documents or after a server-side epoch bump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, yjsEpoch])

  // Switch Editing / Suggesting / Viewing mode in-place
  useEffect(() => {
    const editor = editorRef.current
    const sug = suggestionsExtRef.current
    if (!editor || !sug || editor.isDestroyed) return
    const editable = mode !== 'viewing' && (canWrite || (mode === 'suggesting' && canSuggest))
    editor.updateOptions({
      editable,
      ariaLabel: documentTitle || 'Document editor',
      attributes: editable ? {} : { role: 'document', tabindex: '-1' },
    })
    editor.extensions.get(sug).commands.setMode(mode === 'suggesting' ? 'suggesting' : 'editing')
  }, [mode, canWrite, canSuggest, documentTitle])

  // Update active collab user identity cleanly
  useEffect(() => {
    const editor = editorRef.current
    const col = collabExtRef.current
    if (!editor || !col || editor.isDestroyed) return
    editor.extensions.get(col).commands.setUser({
      id: currentUser.id,
      name: currentUser.name,
      color: pickCollabColor(currentUser.username || currentUser.name),
      avatar: currentUser.avatar,
    })
  }, [currentUser.id, currentUser.name, currentUser.username, currentUser.avatar])

  // Keep Markora's Comments panel persistently mounted inside the rail container (toggled via hidden)
  useEffect(() => {
    const editor = editorRef.current
    const com = commentsExtRef.current
    if (!editor || !com || !commentsContainer || editor.isDestroyed) return
    const panel = createCommentsPanel({
      editor,
      comments: com,
      container: commentsContainer,
      currentUser: { id: currentUser.id, name: currentUser.name, color: pickCollabColor(currentUser.username) },
      mentions: fetchMentions,
      richBody: true,
      formattingToolbar: true,
    })
    commentsPanelRef.current = panel
    return () => {
      commentsPanelRef.current = null
      panel.destroy()
    }
  }, [commentsContainer, documentId, yjsEpoch, currentUser.id, currentUser.name, currentUser.username, fetchMentions])

  // Keep Markora's Suggestions panel persistently mounted inside the rail container
  useEffect(() => {
    const editor = editorRef.current
    const sug = suggestionsExtRef.current
    if (!editor || !sug || !suggestionsContainer || editor.isDestroyed) return
    const panel = createSuggestionsPanel({
      editor,
      suggestions: sug,
      container: suggestionsContainer,
    })
    return () => panel.destroy()
  }, [suggestionsContainer, documentId, yjsEpoch])

  // Sync raw source textarea when toggling sourceMode (flushing pending visual edits first)
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    if (sourceMode) {
      editor.flushChange()
      setRawSource(editor.getMarkdown())
    }
  }, [sourceMode])

  // In-document Find (Ctrl/Cmd+F while inside document canvas)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const active = document.activeElement
        if (active && frameRef.current?.contains(active)) {
          e.preventDefault()
          setFindOpen(true)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const scrollMatchIntoView = useCallback((match: { from: number; to: number }) => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    try {
      const domPos = editor.view.domAtPos(match.from)
      const target = domPos.node instanceof Element ? domPos.node : domPos.node.parentElement
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch { /* ignore */ }
  }, [])

  const applyFindHighlights = useCallback((matches: Array<{ from: number; to: number }>, activeIndex: number) => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    const tr = editor.view.state.tr.setMeta(findHighlightKey, { matches, activeIndex } satisfies FindHighlightState)
    editor.view.dispatch(tr)
  }, [])

  const computeFindMatches = useCallback((query: string, caseSensitive: boolean, inSource: boolean, sourceText: string) => {
    if (!query) return []
    const needle = caseSensitive ? query : query.toLowerCase()
    const matches: Array<{ from: number; to: number }> = []
    if (inSource) {
      const hay = caseSensitive ? sourceText : sourceText.toLowerCase()
      let idx = hay.indexOf(needle)
      while (idx >= 0) {
        matches.push({ from: idx, to: idx + needle.length })
        idx = hay.indexOf(needle, idx + needle.length)
      }
      return matches
    }
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return []
    editor.view.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return true
      const hay = caseSensitive ? node.text : node.text.toLowerCase()
      let idx = hay.indexOf(needle)
      while (idx >= 0) {
        matches.push({ from: pos + idx, to: pos + idx + needle.length })
        idx = hay.indexOf(needle, idx + needle.length)
      }
      return true
    })
    return matches
  }, [])

  const runInDocFind = useCallback((query: string, nextCaseSensitive = findCaseSensitive) => {
    setFindQuery(query)
    setFindCaseSensitive(nextCaseSensitive)
    const matches = computeFindMatches(query, nextCaseSensitive, sourceMode, rawSource)
    setFindMatches(matches)
    setFindIdx(0)
    if (!sourceMode) {
      // Never call editor.focus() while typing in Find — paint ProseMirror decorations and scroll only!
      applyFindHighlights(matches, matches.length > 0 ? 0 : -1)
      if (matches[0]) scrollMatchIntoView(matches[0])
    }
  }, [findCaseSensitive, computeFindMatches, sourceMode, rawSource, applyFindHighlights, scrollMatchIntoView])

  const closeFindBar = useCallback(() => {
    setFindOpen(false)
    applyFindHighlights([], -1)
    editorRef.current?.focus()
  }, [applyFindHighlights])

  const jumpFind = (delta: number) => {
    if (findMatches.length === 0) return
    const next = (findIdx + delta + findMatches.length) % findMatches.length
    setFindIdx(next)
    const match = findMatches[next]
    if (!match) return
    if (sourceMode) {
      const area = sourceAreaRef.current
      if (area) {
        area.setSelectionRange(match.from, match.to)
      }
    } else {
      applyFindHighlights(findMatches, next)
      scrollMatchIntoView(match)
    }
  }

  const replaceCurrent = () => {
    if (!canWrite || mode !== 'editing' || findMatches.length === 0) return
    const match = findMatches[findIdx]
    if (!match) return
    if (sourceMode) {
      const nextText = rawSource.slice(0, match.from) + replaceQuery + rawSource.slice(match.to)
      setRawSource(nextText)
      const editor = editorRef.current
      if (editor && !editor.isDestroyed) editor.commands.reconcileMarkdown(nextText, { emitChange: false })
      onSaveRef.current(nextText)
      const nextMatches = computeFindMatches(findQuery, findCaseSensitive, true, nextText)
      setFindMatches(nextMatches)
      setFindIdx(nextMatches.length > 0 ? Math.min(findIdx, nextMatches.length - 1) : 0)
      return
    }
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    const tr = editor.view.state.tr.insertText(replaceQuery, match.from, match.to)
    editor.view.dispatch(tr)
    const nextMatches = computeFindMatches(findQuery, findCaseSensitive, false, rawSource)
    const nextIdx = nextMatches.length > 0 ? Math.min(findIdx, nextMatches.length - 1) : 0
    setFindMatches(nextMatches)
    setFindIdx(nextIdx)
    applyFindHighlights(nextMatches, nextMatches.length > 0 ? nextIdx : -1)
  }

  const replaceAll = () => {
    if (!canWrite || mode !== 'editing' || findMatches.length === 0) return
    if (sourceMode) {
      let nextText = rawSource
      for (let i = findMatches.length - 1; i >= 0; i--) {
        const m = findMatches[i]!
        nextText = nextText.slice(0, m.from) + replaceQuery + nextText.slice(m.to)
      }
      setRawSource(nextText)
      const editor = editorRef.current
      if (editor && !editor.isDestroyed) editor.commands.reconcileMarkdown(nextText, { emitChange: false })
      onSaveRef.current(nextText)
      setFindMatches([])
      setFindIdx(0)
      notify.success(`Replaced ${findMatches.length} occurrence${findMatches.length === 1 ? '' : 's'}`)
      return
    }
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    let tr = editor.view.state.tr
    for (let i = findMatches.length - 1; i >= 0; i--) {
      const m = findMatches[i]!
      tr = tr.insertText(replaceQuery, m.from, m.to)
    }
    editor.view.dispatch(tr)
    setFindMatches([])
    setFindIdx(0)
    applyFindHighlights([], -1)
    notify.success(`Replaced ${findMatches.length} occurrence${findMatches.length === 1 ? '' : 's'}`)
  }

  // Re-run find highlights cleanly when switching Visual <-> Source while Find bar is open.
  useEffect(() => {
    if (!findOpen || !findQuery) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      const matches = computeFindMatches(findQuery, findCaseSensitive, sourceMode, rawSource)
      setFindMatches(matches)
      setFindIdx(0)
      if (!sourceMode) applyFindHighlights(matches, matches.length > 0 ? 0 : -1)
    })
    return () => { active = false }
  }, [findOpen, sourceMode]) // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    getMarkdown() {
      return editorRef.current && !editorRef.current.isDestroyed ? editorRef.current.getMarkdown() : rawSource
    },
    setMarkdown(markdown: string) {
      const editor = editorRef.current
      setRawSource(markdown)
      if (editor && !editor.isDestroyed) {
        const before = editor.getMarkdown()
        editor.commands.reconcileMarkdown(markdown, { emitChange: true })
        revealChanged(changedBlocks(editor, before), { overlayIn: frameRef.current ?? undefined })
      }
      onSaveRef.current(markdown)
    },
    jumpToHeading(pos: number) {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed) return
      editor.focus({ anchor: pos + 1 })
      const dom = editor.view.nodeDOM(pos)
      if (dom instanceof Element) {
        revealChanged([dom], { overlayIn: frameRef.current ?? undefined })
      }
    },
    focusComment(threadId: string) {
      const editor = editorRef.current
      const com = commentsExtRef.current
      if (!editor || !com || editor.isDestroyed) return
      editor.extensions.get(com).commands.setActiveThread(threadId)
      editor.extensions.get(com).commands.scrollToThread(threadId)
    },
    applyAiPatch(patch: string, asSuggestion: boolean) {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (!editor || editor.isDestroyed) return false
      const before = editor.getMarkdown()
      const applied = applyPatch(before, patch)
      if (!applied.ok) {
        notify.error(applied.error)
        return false
      }
      if (asSuggestion && sug) {
        if (!editor.view.editable) {
          notify.error('Switch to Edit or Suggest mode before applying Tracked Suggestions.')
          return false
        }
        // Compute per-hunk spans via line diff and apply in reverse document order so untouched
        // middle paragraphs between multiple hunks stay intact!
        const map = editor.getMarkdownWithSourceMap()
        const changes = diffLines(before, applied.text)
        const hunks: Array<{ start: number; end: number; replacement: string }> = []
        let offset = 0
        for (let i = 0; i < changes.length; i++) {
          const part = changes[i]!
          if (!part.added && !part.removed) {
            offset += part.value.length
            continue
          }
          if (part.removed) {
            const start = offset
            const end = offset + part.value.length
            offset = end
            const next = changes[i + 1]
            if (next?.added) {
              hunks.push({ start, end, replacement: next.value })
              i++
            } else {
              hunks.push({ start, end, replacement: '' })
            }
          } else if (part.added) {
            hunks.push({ start: offset, end: offset, replacement: part.value })
          }
        }
        const sugCmds = editor.extensions.get(sug).commands
        let anyChanged = false
        let firstFrom = -1
        for (let idx = hunks.length - 1; idx >= 0; idx--) {
          const h = hunks[idx]!
          const from = map.markdownOffsetToPos(Math.min(h.start, map.markdown.length))
          const to = map.markdownOffsetToPos(Math.min(h.end, map.markdown.length))
          const replacement = h.replacement.replace(/\n$/, '')
          let changed = false
          if (to > from && replacement.length > 0) {
            changed = Boolean(sugCmds.suggestReplace(from, to, replacement))
          } else if (to > from) {
            changed = Boolean(sugCmds.suggestDelete(from, to))
          } else if (replacement.length > 0) {
            changed = Boolean(sugCmds.suggestInsert(replacement, { pos: from }))
          }
          if (changed) {
            anyChanged = true
            firstFrom = from
          }
        }
        if (!anyChanged) {
          notify.error('Could not apply Tracked Suggestions in the current editor state.')
          return false
        }
        if (firstFrom >= 0) {
          const dom = editor.view.nodeDOM(Math.max(0, firstFrom - 1))
          if (dom instanceof Element) revealChanged([dom], { overlayIn: frameRef.current ?? undefined })
        }
      } else {
        if (!canWrite) {
          notify.error('You do not have permission to edit this document directly.')
          return false
        }
        editor.commands.reconcileMarkdown(applied.text, { emitChange: true })
        revealChanged(changedBlocks(editor, before), { overlayIn: frameRef.current ?? undefined })
        onSaveRef.current(applied.text)
      }
      return true
    },
    acceptAllSuggestions() {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (editor && sug && !editor.isDestroyed && canWrite) editor.extensions.get(sug).commands.acceptAll()
    },
    rejectAllSuggestions() {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (editor && sug && !editor.isDestroyed && canWrite) editor.extensions.get(sug).commands.rejectAll()
    },
    setOverlapPolicy(policy: OverlappingHighlightPolicy) {
      const editor = editorRef.current
      const com = commentsExtRef.current
      if (editor && com && !editor.isDestroyed) editor.extensions.get(com).commands.setOverlappingPolicy(policy)
    },
    openInlineAi() {
      const editor = editorRef.current
      const sel = editor?.view.state.selection
      const text = editor && sel && !sel.empty ? editor.view.state.doc.textBetween(sel.from, sel.to, '\n') : ''
      setAiSelection({ text, from: sel?.from ?? 0, to: sel?.to ?? 0 })
      setAiOpen(true)
    },
    openFindBar() {
      setFindOpen(true)
      requestAnimationFrame(() => findInputRef.current?.focus())
    },
    prepareFileDrop(point) {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed || !canWrite || !editor.view.editable) return null
      // Resolve the drop point before the dialog covers the editor. A drop in
      // the canvas margins appends to the document, never replacing selected text.
      const { view } = editor
      const original = view.state.doc
      const position = view.posAtCoords(point)?.pos ?? original.content.size
      return files => {
        if (editor !== editorRef.current || editor.isDestroyed || !view.editable ||
            modeRef.current !== 'editing' || sourceModeRef.current) {
          throw new Error('The editor changed. Drop the files again to review them.')
        }
        const { state } = view
        // A collaborator may have edited the page while the review was open.
        if (!original.eq(state.doc)) throw new Error('The document changed. Drop the files again to choose where to insert them.')
        const at = state.doc.resolve(position)
        const cursor = TextSelection.between(at, at)
        if (!cursor.empty) throw new Error('Choose a text position to insert the files.')
        view.dispatch(state.tr.setSelection(cursor))
        editor.assets.upload(files)
      }
    },
    insertAttachment({ url, name, kind }) {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed || !canWrite) return
      const safeName = name.replace(/[\\[\]]/g, ch => `\\${ch}`)
      if (kind === 'image') {
        editor.focus()
        editor.commands.pasteMarkdown(`![${safeName}](${url})`)
        return
      }
      const ext = attachmentsExtRef.current
      if (ext) {
        editor.focus()
        const ok = editor.extensions.get(ext).commands.insertAttachment({ url, name })
        if (ok) return
      }
      editor.focus()
      editor.commands.pasteMarkdown(`[${safeName}](${url})`)
    },
    flush() {
      if (editorRef.current && !editorRef.current.isDestroyed) {
        editorRef.current.flushChange()
      }
    },
  }))

  const applyInlineAi = (text: string, applyMode: 'suggest' | 'replace' | 'insert'): boolean => {
    const editor = editorRef.current
    const sug = suggestionsExtRef.current
    if (!editor || editor.isDestroyed) return false
    const maxPos = Math.max(1, editor.view.state.doc.content.size)
    const safeFrom = Math.min(Math.max(1, aiSelection.from), maxPos)
    const safeTo = Math.min(Math.max(safeFrom, aiSelection.to), maxPos)

    if (applyMode === 'suggest' && sug) {
      if (!editor.view.editable) {
        notify.error('Switch out of Read-only View mode before applying Tracked Suggestions.')
        return false
      }
      const apiSug = editor.extensions.get(sug).commands
      const ok = safeFrom < safeTo
        ? Boolean(apiSug.suggestReplace(safeFrom, safeTo, text))
        : Boolean(apiSug.suggestInsert(text, { pos: safeFrom }))
      if (!ok) {
        notify.error('Could not apply Tracked Suggestion.')
        return false
      }
      return true
    }
    if (!canWrite) return false
    if (applyMode === 'replace' && safeFrom < safeTo) {
      editor.focus({ anchor: safeFrom, head: safeTo })
      editor.commands.pasteMarkdown(text)
      return true
    }
    editor.focus({ anchor: Math.min(maxPos, Math.max(1, safeTo || maxPos - 1)) })
    editor.commands.pasteMarkdown(`\n\n${text}`)
    return true
  }

  const openInsertLink = () => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    if (toolbar.link) {
      editor.commands.removeLink()
      return
    }
    openLinkFnRef.current?.(editor.view)
  }

  const triggerCreateComment = () => {
    const editor = editorRef.current
    const com = commentsExtRef.current
    if (!editor || !com || editor.isDestroyed) return
    const sel = editor.extensions.get(com).state.getSelection()
    onOpenCommentsRef.current?.()
    setFloatingRect(null)
    if (sel) {
      requestAnimationFrame(() => commentsPanelRef.current?.openComposer(sel))
    } else {
      editor.extensions.get(com).commands.createThread({ activate: true })
    }
  }

  const uploadSelectedFiles = (event: ChangeEvent<HTMLInputElement>, forcedKind: AttachmentKind) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0 || !editorRef.current || editorRef.current.isDestroyed) return
    for (const file of files) {
      uploadKindByFileRef.current.set(file, forcedKind)
    }
    editorRef.current.focus()
    void editorRef.current.assets.upload(files)
  }

  return (
    <div ref={frameRef} className="fl-studio__editor-frame" data-editor-mode={mode}>
      {canWrite && (
        <>
          <input
            ref={imageInputRef}
            type="file"
            accept={ATTACHMENT_IMAGE_ACCEPT}
            multiple
            tabIndex={-1}
            aria-hidden="true"
            className="fl-sr-only"
            onChange={e => uploadSelectedFiles(e, 'image')}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept={ATTACHMENT_VIDEO_ACCEPT}
            multiple
            tabIndex={-1}
            aria-hidden="true"
            className="fl-sr-only"
            onChange={e => uploadSelectedFiles(e, 'file')}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            className="fl-sr-only"
            onChange={e => uploadSelectedFiles(e, 'file')}
          />
        </>
      )}
      {canWrite && !sourceMode && mode !== 'viewing' && (
        <div className="fl-editor-toolbar" role="toolbar" aria-label="Document formatting">
          <IconButton icon="undo" label="Undo" size="sm" disabled={!toolbar.canUndo} onClick={() => editorRef.current?.commands.undo()} />
          <IconButton icon="redo" label="Redo" size="sm" disabled={!toolbar.canRedo} onClick={() => editorRef.current?.commands.redo()} />
          <span className="fl-editor-toolbar__sep" />
          <button type="button" className={`fl-editor-toolbar__btn ${toolbar.h1 ? 'is-active' : ''}`} aria-pressed={toolbar.h1} onClick={() => editorRef.current?.commands.setHeading(1)}>H1</button>
          <button type="button" className={`fl-editor-toolbar__btn ${toolbar.h2 ? 'is-active' : ''}`} aria-pressed={toolbar.h2} onClick={() => editorRef.current?.commands.setHeading(2)}>H2</button>
          <button type="button" className={`fl-editor-toolbar__btn ${toolbar.h3 ? 'is-active' : ''}`} aria-pressed={toolbar.h3} onClick={() => editorRef.current?.commands.setHeading(3)}>H3</button>
          <span className="fl-editor-toolbar__sep" />
          <IconButton icon="bold" label="Bold" size="sm" aria-pressed={toolbar.bold} onClick={() => editorRef.current?.commands.toggleMark('strong')} />
          <IconButton icon="italic" label="Italic" size="sm" aria-pressed={toolbar.italic} onClick={() => editorRef.current?.commands.toggleMark('em')} />
          <IconButton icon="strike" label="Strikethrough" size="sm" aria-pressed={toolbar.strike} onClick={() => editorRef.current?.commands.toggleMark('strike')} />
          <IconButton icon="code" label="Inline code" size="sm" aria-pressed={toolbar.code} onClick={() => editorRef.current?.commands.toggleMark('code')} />
          <IconButton icon="link" label={toolbar.link ? 'Remove link' : 'Insert link'} size="sm" aria-pressed={toolbar.link} onClick={openInsertLink} />
          <span className="fl-editor-toolbar__sep" />
          <IconButton icon="list" label="Bullet list" size="sm" aria-pressed={toolbar.bulletList} onClick={() => editorRef.current?.commands.toggleBulletList()} />
          <IconButton icon="listOrdered" label="Numbered list" size="sm" aria-pressed={toolbar.orderedList} onClick={() => editorRef.current?.commands.toggleOrderedList()} />
          <IconButton icon="listTodo" label="Task checklist" size="sm" aria-pressed={toolbar.taskList} onClick={() => editorRef.current?.commands.toggleTaskList()} />
          <IconButton icon="quote" label="Quote" size="sm" aria-pressed={toolbar.blockquote} onClick={() => editorRef.current?.commands.toggleBlockquote()} />
          <IconButton icon="codeBlock" label="Code block" size="sm" aria-pressed={toolbar.codeBlock} onClick={() => editorRef.current?.commands.setCodeBlock()} />
          <IconButton icon="table" label="Insert table" size="sm" aria-pressed={toolbar.table} onClick={() => editorRef.current?.commands.insertTable({ rows: 3, columns: 3 })} />
          {toolbar.table && (
            <>
              <button type="button" className="fl-editor-toolbar__btn" onClick={() => editorRef.current?.commands.addTableRow('after')}>+Row</button>
              <button type="button" className="fl-editor-toolbar__btn" onClick={() => editorRef.current?.commands.addTableColumn('after')}>+Col</button>
              <button type="button" className="fl-editor-toolbar__btn" onClick={() => editorRef.current?.commands.deleteTable()}>Del Table</button>
            </>
          )}
          <span className="fl-editor-toolbar__sep" />
          <IconButton icon="image" label="Upload image" size="sm" onClick={() => imageInputRef.current?.click()} />
          <IconButton icon="video" label="Upload video" size="sm" onClick={() => videoInputRef.current?.click()} />
          <IconButton icon="paperclip" label="Attach file or HTML" size="sm" onClick={() => fileInputRef.current?.click()} />
          <span className="fl-editor-toolbar__sep" />
          <IconButton icon="search" label="Find in document (Ctrl/Cmd+F)" size="sm" aria-pressed={findOpen} onClick={() => (findOpen ? closeFindBar() : setFindOpen(true))} />
          {pluginToolbarActions.map(item => (
            <ErrorBoundary key={item.id} label={`plugin-toolbar:${item.id}`} fallback={() => null}>
              <Fragment>{item.render()}</Fragment>
            </ErrorBoundary>
          ))}
        </div>
      )}

      {findOpen && (
        <div className="fl-find-bar" role="search" aria-label="Find in document">
          <Icon name="search" size={14} />
          <input
            ref={findInputRef}
            className="fl-input fl-input--sm"
            autoFocus
            placeholder="Find in document…"
            value={findQuery}
            onChange={e => runInDocFind(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                jumpFind(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                closeFindBar()
              }
            }}
          />
          <button
            type="button"
            className={cx('fl-editor-toolbar__btn', findCaseSensitive && 'is-active')}
            aria-pressed={findCaseSensitive}
            title="Match case"
            onClick={() => runInDocFind(findQuery, !findCaseSensitive)}
          >
            Aa
          </button>
          <span className="fl-muted fl-small" role="status" aria-live="polite" style={{ minWidth: 56, textAlign: 'center' }}>
            {findMatches.length > 0 ? `${findIdx + 1} / ${findMatches.length}` : findQuery ? '0 matches' : ''}
          </span>
          <IconButton icon="chevronLeft" label="Previous match" size="sm" disabled={findMatches.length === 0} onClick={() => jumpFind(-1)} />
          <IconButton icon="chevronRight" label="Next match" size="sm" disabled={findMatches.length === 0} onClick={() => jumpFind(1)} />
          {canWrite && mode === 'editing' && (
            <button
              type="button"
              className={cx('fl-editor-toolbar__btn', showReplace && 'is-active')}
              aria-pressed={showReplace}
              onClick={() => setShowReplace(v => !v)}
            >
              Replace
            </button>
          )}
          <IconButton icon="close" label="Close find bar" size="sm" onClick={closeFindBar} />
          {showReplace && canWrite && mode === 'editing' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', paddingTop: 4 }}>
              <input
                className="fl-input fl-input--sm"
                placeholder="Replace with…"
                value={replaceQuery}
                onChange={e => setReplaceQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    replaceCurrent()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    closeFindBar()
                  }
                }}
              />
              <Button size="sm" disabled={findMatches.length === 0} onClick={replaceCurrent}>Replace</Button>
              <Button size="sm" disabled={findMatches.length === 0} onClick={replaceAll}>All</Button>
            </div>
          )}
        </div>
      )}

      {uploadAlert && (
        <div className="fl-upload-status fl-upload-status--failed" role="alert">
          <Icon name="alert" size={14} />
          <span>{uploadAlert}</span>
          <Button size="sm" variant="ghost" onClick={() => setUploadAlert(null)}>Dismiss</Button>
        </div>
      )}

      {activeUploads.map(item => (
        <div
          key={item.id}
          className={cx('fl-upload-status', item.status === 'failed' && 'fl-upload-status--failed')}
          role={item.status === 'failed' ? 'alert' : 'status'}
        >
          {item.status === 'uploading' ? <span className="fl-spinner" aria-hidden="true" /> : <Icon name="alert" size={14} />}
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.status === 'uploading'
              ? `Uploading ${item.file.name || 'file'}${typeof item.progress === 'number' ? ` (${Math.round(item.progress * 100)}%)` : '…'}`
              : `Upload failed: ${item.file.name || 'file'}${item.error?.message ? ` — ${item.error.message}` : ''}`}
          </span>
          {item.status === 'uploading' ? (
            <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>Cancel</Button>
          ) : (
            <>
              <Button size="sm" onClick={() => editorRef.current?.assets.retry(item.id)}>Retry</Button>
              <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>Dismiss</Button>
            </>
          )}
        </div>
      ))}

      <div style={{ display: sourceMode ? 'none' : 'block' }}>
        <div ref={hostRef} className="fl-studio__editor-host" />
      </div>

      {sourceMode && (
        <textarea
          ref={sourceAreaRef}
          className="fl-studio__source-area"
          aria-label={`${documentTitle || 'Document'} Markdown source`}
          spellCheck={false}
          value={rawSource}
          readOnly={!canWrite || mode !== 'editing'}
          onChange={e => {
            if (!canWrite || mode !== 'editing') return
            const next = e.target.value
            setRawSource(next)
            const editor = editorRef.current
            if (editor && !editor.isDestroyed) {
              // Never fall back to resetMarkdown() when reconcileMarkdown returns false (false = semantically unchanged).
              editor.commands.reconcileMarkdown(next, { emitChange: false })
            }
            onSaveRef.current(next)
          }}
        />
      )}

      {floatingRect && !sourceMode && !findOpen && (
        <div
          className="fl-floating-toolbar"
          role="toolbar"
          aria-label="Selection actions"
          style={{ top: floatingRect.top, left: floatingRect.left }}
          onMouseDown={e => e.preventDefault()}
          onPointerDown={e => e.preventDefault()}
        >
          {canWrite && (
            <>
              <IconButton icon="bold" label="Bold" size="sm" aria-pressed={toolbar.bold} onClick={() => editorRef.current?.commands.toggleMark('strong')} />
              <IconButton icon="italic" label="Italic" size="sm" aria-pressed={toolbar.italic} onClick={() => editorRef.current?.commands.toggleMark('em')} />
              <IconButton icon="strike" label="Strikethrough" size="sm" aria-pressed={toolbar.strike} onClick={() => editorRef.current?.commands.toggleMark('strike')} />
              <IconButton icon="code" label="Inline code" size="sm" aria-pressed={toolbar.code} onClick={() => editorRef.current?.commands.toggleMark('code')} />
              <span className="fl-floating-toolbar__sep" />
            </>
          )}
          {canComment && (
            <IconButton
              icon="comment"
              label="Highlight & Comment"
              size="sm"
              onClick={triggerCreateComment}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            icon="sparkles"
            onClick={() => {
              setAiSelection({ text: floatingRect.text, from: floatingRect.from, to: floatingRect.to })
              setFloatingRect(null)
              setAiOpen(true)
            }}
          >
            Ask AI
          </Button>
        </div>
      )}

      <InlineAICopilot
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        documentTitle={documentTitle}
        selectedText={aiSelection.text}
        surroundingText={rawSource}
        canSuggest={canSuggest}
        canWrite={canWrite}
        onApply={applyInlineAi}
      />

      <ImageLightbox
        images={lightbox.images}
        index={lightbox.index}
        onIndexChange={next => setLightbox(prev => ({ ...prev, index: next }))}
      />
    </div>
  )
}

export function OutlineList({
  headings,
  activePos,
  onJump,
}: {
  headings: readonly OutlineHeading[]
  activePos?: number | null
  onJump: (pos: number) => void
}) {
  if (headings.length === 0) {
    return (
      <div className="fl-muted fl-small" style={{ padding: '12px 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="outline" size={16} />
        <span>Add headings (# H1, ## H2…) to build an interactive outline.</span>
      </div>
    )
  }
  return (
    <nav aria-label="Document outline" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {headings.map((h, i) => (
        <button
          key={`${h.pos}-${i}`}
          type="button"
          className={cx('fl-outline-item', activePos === h.pos && 'is-active')}
          aria-current={activePos === h.pos ? 'location' : undefined}
          style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
          onClick={() => onJump(h.pos)}
        >
          {h.text}
        </button>
      ))}
    </nav>
  )
}
