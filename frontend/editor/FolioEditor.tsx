import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { createEditor, type CreateEditorOptions, type MarkdownEditor } from 'markora'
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
  type OverlappingHighlightPolicy,
} from 'markora/comments'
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
import { toast } from 'sonner'
import { PEOPLE_PATH, type PersonLookupItem } from '#shared/access.ts'
import { docCommentsPath } from '#shared/documents.ts'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '#shared/notifications.ts'
import { applyPatch } from '#shared/textPatch.ts'
import { api } from '../api.ts'
import { hasHooks, runHook } from '../plugins/registry.ts'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { InlineAICopilot } from './InlineAICopilot.tsx'

export type EditorMode = 'editing' | 'suggesting' | 'viewing'

export interface OutlineHeading {
  pos: number
  level: number
  text: string
}

export interface FolioEditorHandle {
  getMarkdown(): string
  setMarkdown(markdown: string): void
  jumpToHeading(pos: number): void
  applyAiPatch(patch: string, asSuggestion: boolean): boolean
  acceptAllSuggestions(): void
  rejectAllSuggestions(): void
  setOverlapPolicy(policy: OverlappingHighlightPolicy): void
  openInlineAi(): void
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
  onHeadingsChange,
  onCountsChange,
  onEpochResync,
}: {
  ref?: Ref<FolioEditorHandle>
  documentId: string
  documentTitle: string
  yjsEpoch: number
  initialMarkdown: string
  shareToken?: string
  sharePassword?: string
  currentUser: { id?: string; name: string; username: string }
  mode: EditorMode
  sourceMode: boolean
  commentsContainer: HTMLDivElement | null
  suggestionsContainer: HTMLDivElement | null
  canWrite: boolean
  canComment: boolean
  canSuggest: boolean
  onSaveMarkdown: (markdown: string) => void
  onPeersChange: (peers: readonly CollabPeer[]) => void
  onHeadingsChange: (headings: OutlineHeading[]) => void
  onCountsChange: (counts: { openComments: number; suggestions: number }) => void
  onEpochResync: () => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<MarkdownEditor | null>(null)
  const commentsExtRef = useRef<ReturnType<typeof createCommentsExtension> | null>(null)
  const suggestionsExtRef = useRef<ReturnType<typeof createSuggestionsExtension> | null>(null)
  const collabExtRef = useRef<ReturnType<typeof createCollabExtension> | null>(null)

  const onSaveRef = useRef(onSaveMarkdown)
  const onPeersRef = useRef(onPeersChange)
  const onHeadingsRef = useRef(onHeadingsChange)
  const onCountsRef = useRef(onCountsChange)
  const onEpochResyncRef = useRef(onEpochResync)
  const userRef = useRef(currentUser)

  useEffect(() => {
    onSaveRef.current = onSaveMarkdown
    onPeersRef.current = onPeersChange
    onHeadingsRef.current = onHeadingsChange
    onCountsRef.current = onCountsChange
    onEpochResyncRef.current = onEpochResync
    userRef.current = currentUser
  })

  const [rawSource, setRawSource] = useState(initialMarkdown)
  const [floatingRect, setFloatingRect] = useState<{ top: number; left: number; text: string; from: number; to: number } | null>(null)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiSelection, setAiSelection] = useState<{ text: string; from: number; to: number }>({ text: '', from: 0, to: 0 })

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

  const fetchMentions = useCallback(async (query: string): Promise<MentionItem[]> => {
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
      },
      cursors: { labelBehavior: 'auto', showCodeBlockCursors: true },
      onPeersChange: peers => onPeersRef.current(peers),
    })

    let commentSyncTimer: ReturnType<typeof setTimeout> | null = null
    const comments = createCommentsExtension({
      currentUser: () => ({ id: userRef.current.id, name: userRef.current.name, color: userColor }),
      allowInReadOnly: canComment,
      mentions: fetchMentions,
      onThreadsChange: threads => {
        const openCount = threads.filter(t => t.status === 'open').length
        const sugCount = editorRef.current?.extensions.get(suggestions).state.getSuggestions().length ?? 0
        onCountsRef.current({ openComments: openCount, suggestions: sugCount })

        if (!canComment) return
        if (commentSyncTimer) clearTimeout(commentSyncTimer)
        commentSyncTimer = setTimeout(() => {
          const payload = threads.map(t => ({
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
          void api(`${docCommentsPath(documentId)}/sync`, { method: 'PUT', body: { threads: payload } }).catch(() => undefined)
        }, 900)
      },
    })

    const suggestions = createSuggestionsExtension({
      initialMode: mode === 'suggesting' ? 'suggesting' : 'editing',
      currentUser: () => ({ id: userRef.current.id, name: userRef.current.name, color: userColor }),
      markdownMode: 'original',
      onSuggestionsChange: list => {
        const openCount = editorRef.current?.extensions.get(comments).state.getThreads({ status: 'open' }).length ?? 0
        onCountsRef.current({ openComments: openCount, suggestions: list.length })
      },
    })

    const mentions = createMentionsExtension({
      items: fetchMentions,
    })

    collabExtRef.current = collab
    commentsExtRef.current = comments
    suggestionsExtRef.current = suggestions

    const baseOptions: CreateEditorOptions = {
      element: el,
      editable: mode !== 'viewing' && (canWrite || canSuggest),
      placeholder: 'Start writing Markdown, type "/" for commands or "/ai" for AI copilot…',
      callouts: true,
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
        ],
      },
      extensions: [collab, comments, suggestions, mentions],
      resources: {
        assets: {
          allowedMimeTypes: ['*/*'],
          maxFileBytes: 25 * 1024 * 1024,
          async upload({ file, signal }) {
            const uploaded = await api<UploadedAttachment>(
              `${ATTACHMENTS_PATH}?documentId=${encodeURIComponent(documentId)}`,
              {
                method: 'POST',
                body: file,
                headers: {
                  'Content-Type': file.type || 'application/octet-stream',
                  'X-Attachment-Filename': encodeURIComponent(file.name),
                },
                signal,
              },
            )
            return uploaded.kind === 'image'
              ? { kind: 'image', url: uploaded.url, alt: uploaded.filename }
              : { kind: 'link', url: uploaded.url, label: uploaded.filename }
          },
        },
      },
      onChange: md => {
        setRawSource(md)
        if (canWrite) onSaveRef.current(md)
      },
    }

    const finalOptions = hasHooks('editor.configure')
      ? runHook('editor.configure', { documentId, options: baseOptions }, i => i.options)
      : baseOptions

    const editor = createEditor(finalOptions)
    editorRef.current = editor

    const commentsSync = createYjsCommentsSync(doc, editor, comments)

    // Connect authenticated Yjs WebSocket
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = new URL(`${wsProto}//${window.location.host}/ws/docs/${encodeURIComponent(documentId)}`)
    if (shareToken) wsUrl.searchParams.set('shareToken', shareToken)
    if (sharePassword) wsUrl.searchParams.set('sharePassword', sharePassword)

    let seeded = false
    const ws = createWebSocketSync(doc, awareness, wsUrl.href, {
      onSynced(synced) {
        if (synced && !seeded) {
          seeded = true
          if (initialMarkdown) {
            editor.extensions.get(collab).commands.seedFromMarkdown(initialMarkdown, { force: false })
          }
          extractOutline(editor)
        }
      },
      onStatusChange(status) {
        if (status === 'disconnected') {
          // If server evicted room after restore, reload cleanly when reconnecting
        }
      },
    })

    // Seed fallback if WS takes >900ms (e.g. offline preview)
    const fallbackSeed = setTimeout(() => {
      if (!seeded && !editor.isDestroyed) {
        seeded = true
        if (initialMarkdown) {
          editor.extensions.get(collab).commands.seedFromMarkdown(initialMarkdown, { force: false })
        }
        extractOutline(editor)
      }
    }, 900)

    const unsubUpdate = editor.subscribe('update', () => {
      extractOutline(editor)
    })

    const unsubSel = editor.subscribe('selection', () => {
      const sel = editor.view.state.selection
      if (sel.empty || !editor.view.hasFocus()) {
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
        const left = Math.max(16, Math.min(window.innerWidth - 320, (start.left + end.right) / 2 - 140))
        const top = Math.max(58, start.top - 46)
        setFloatingRect({ top, left, text, from: sel.from, to: sel.to })
      } catch {
        setFloatingRect(null)
      }
    })

    const unsubBlur = editor.subscribe('blur', () => {
      setTimeout(() => setFloatingRect(null), 160)
    })

    return () => {
      clearTimeout(fallbackSeed)
      if (commentSyncTimer) clearTimeout(commentSyncTimer)
      unsubUpdate()
      unsubSel()
      unsubBlur()
      commentsSync.destroy()
      ws.destroy()
      editor.destroy()
      awareness.destroy()
      doc.destroy()
      editorRef.current = null
    }
    // Remount editor cleanly only when switching documents or after a server-side version restore epoch bump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, yjsEpoch])

  // Switch Editing / Suggesting / Viewing mode in-place without remounting Markora!
  useEffect(() => {
    const editor = editorRef.current
    const sug = suggestionsExtRef.current
    if (!editor || !sug || editor.isDestroyed) return
    const editable = mode !== 'viewing' && (canWrite || (mode === 'suggesting' && canSuggest))
    editor.updateOptions({
      editable,
      attributes: editable ? {} : { role: 'document', tabindex: '-1' },
    })
    editor.extensions.get(sug).commands.setMode(mode === 'suggesting' ? 'suggesting' : 'editing')
  }, [mode, canWrite, canSuggest])

  // Update active collab user identity cleanly
  useEffect(() => {
    const editor = editorRef.current
    const col = collabExtRef.current
    if (!editor || !col || editor.isDestroyed) return
    editor.extensions.get(col).commands.setUser({
      id: currentUser.id,
      name: currentUser.name,
      color: pickCollabColor(currentUser.username || currentUser.name),
    })
  }, [currentUser.id, currentUser.name, currentUser.username])

  // Attach Markora's built-in Comments panel into the right-rail container when visible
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
    return () => panel.destroy()
  }, [commentsContainer, documentId, yjsEpoch, currentUser.id, currentUser.name, currentUser.username, fetchMentions])

  // Attach Markora's built-in Suggestions panel into the right-rail container when visible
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

  // Sync raw source textarea when toggling sourceMode
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    if (sourceMode) {
      setRawSource(editor.getMarkdown())
    }
  }, [sourceMode])

  useImperativeHandle(ref, () => ({
    getMarkdown() {
      return editorRef.current && !editorRef.current.isDestroyed ? editorRef.current.getMarkdown() : rawSource
    },
    setMarkdown(markdown: string) {
      const editor = editorRef.current
      setRawSource(markdown)
      if (editor && !editor.isDestroyed) {
        if (!editor.commands.reconcileMarkdown(markdown, { emitChange: true })) {
          editor.commands.resetMarkdown(markdown, { emitChange: true })
        }
      }
      onSaveRef.current(markdown)
    },
    jumpToHeading(pos: number) {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed) return
      editor.focus({ anchor: pos + 1 })
      const dom = editor.view.nodeDOM(pos)
      if (dom instanceof HTMLElement) {
        dom.scrollIntoView({ behavior: 'smooth', block: 'center' })
        dom.classList.remove('fl-revealed')
        void dom.offsetWidth
        dom.classList.add('fl-revealed')
      }
    },
    applyAiPatch(patch: string, asSuggestion: boolean) {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (!editor || editor.isDestroyed) return false
      const current = editor.getMarkdown()
      const applied = applyPatch(current, patch)
      if (!applied.ok) {
        toast.error(applied.error)
        return false
      }
      if (asSuggestion && sug) {
        const endPos = editor.view.state.doc.content.size
        editor.extensions.get(sug).commands.suggestReplace(1, Math.max(1, endPos - 1), applied.text)
      } else {
        if (!editor.commands.reconcileMarkdown(applied.text, { emitChange: true })) {
          editor.commands.resetMarkdown(applied.text, { emitChange: true })
        }
        onSaveRef.current(applied.text)
      }
      return true
    },
    acceptAllSuggestions() {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (editor && sug && !editor.isDestroyed) editor.extensions.get(sug).commands.acceptAll()
    },
    rejectAllSuggestions() {
      const editor = editorRef.current
      const sug = suggestionsExtRef.current
      if (editor && sug && !editor.isDestroyed) editor.extensions.get(sug).commands.rejectAll()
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
  }))

  const applyInlineAi = (text: string, applyMode: 'suggest' | 'replace' | 'insert') => {
    const editor = editorRef.current
    const sug = suggestionsExtRef.current
    if (!editor || editor.isDestroyed) return
    if (applyMode === 'suggest' && sug) {
      const apiSug = editor.extensions.get(sug).commands
      if (aiSelection.from < aiSelection.to) {
        apiSug.suggestReplace(aiSelection.from, aiSelection.to, text)
      } else {
        apiSug.suggestInsert(text)
      }
      return
    }
    if (applyMode === 'replace' && aiSelection.from < aiSelection.to) {
      editor.focus({ anchor: aiSelection.from, head: aiSelection.to })
      editor.commands.pasteMarkdown(text)
      return
    }
    editor.focus({ anchor: Math.max(1, aiSelection.to || editor.view.state.doc.content.size - 1) })
    editor.commands.pasteMarkdown(`\n\n${text}`)
  }

  return (
    <>
      <div style={{ display: sourceMode ? 'none' : 'block' }}>
        <div ref={hostRef} className="fl-studio__editor-host" />
      </div>

      {sourceMode && (
        <textarea
          className="fl-studio__source-area"
          value={rawSource}
          readOnly={!canWrite}
          onChange={e => {
            const next = e.target.value
            setRawSource(next)
            const editor = editorRef.current
            if (editor && !editor.isDestroyed) {
              if (!editor.commands.reconcileMarkdown(next, { emitChange: false })) {
                editor.commands.resetMarkdown(next, { emitChange: false })
              }
            }
            if (canWrite) onSaveRef.current(next)
          }}
        />
      )}

      {floatingRect && !sourceMode && (
        <div
          className="fl-floating-toolbar"
          style={{ top: floatingRect.top, left: floatingRect.left }}
          onMouseDown={e => e.preventDefault()}
          onPointerDown={e => e.preventDefault()}
        >
          {canWrite && (
            <>
              <IconButton icon="bold" label="Bold" size="sm" onClick={() => editorRef.current?.commands.toggleMark('strong')} />
              <IconButton icon="italic" label="Italic" size="sm" onClick={() => editorRef.current?.commands.toggleMark('em')} />
              <IconButton icon="strike" label="Strikethrough" size="sm" onClick={() => editorRef.current?.commands.toggleMark('strike')} />
              <IconButton icon="code" label="Inline code" size="sm" onClick={() => editorRef.current?.commands.toggleMark('code')} />
              <span className="fl-floating-toolbar__sep" />
            </>
          )}
          {canComment && (
            <IconButton
              icon="comment"
              label="Highlight & Comment"
              size="sm"
              onClick={() => {
                const editor = editorRef.current
                const com = commentsExtRef.current
                if (editor && com) editor.extensions.get(com).commands.createThread()
                setFloatingRect(null)
              }}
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
        documentId={documentId}
        documentTitle={documentTitle}
        selectedText={aiSelection.text}
        surroundingText={rawSource}
        canSuggest={canSuggest}
        canWrite={canWrite}
        onApply={applyInlineAi}
      />

      <span style={{ display: 'none' }} data-epoch={yjsEpoch} />
    </>
  )
}

export function OutlineList({
  headings,
  onJump,
}: {
  headings: readonly OutlineHeading[]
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
          className="fl-outline-item"
          style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
          onClick={() => onJump(h.pos)}
        >
          {h.text}
        </button>
      ))}
    </nav>
  )
}
