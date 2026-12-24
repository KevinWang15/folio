import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import {
  AskAIError,
  AskAIHistory,
  AskAIMessages,
  AskAIProvider,
  AskAIThread,
  memoryConversationStore,
  useAskAI,
  usePanelLayout,
  type ResizeEdge,
} from '@kevinwang15/byok-ai'
import { AI_CONFIG_PATH, type AiClientConfigResponse, type AiGatewayPublicConfig } from '#shared/ai.ts'
import { api } from '../api.ts'
import { PAGE_DATA_READER, readPageData } from '../lib/pageContext.ts'
import { PAGE_PARTS_READER, pagePartsReader } from '../lib/pageParts.ts'
import { hasHooks, runHook, usePluginRegistryVersion } from '../plugins/registry.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Icon, IconButton } from '../ui/index.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { ASK_LIMITS, AssistantContext, BUILD_LIMITS, type AssistantConfig } from './config.ts'
import { buildFolioSystemPrompt, createFolioTools } from './folioTools.ts'
import { buildAssistantProviders, createGatewayMcpServers } from './gateway.ts'
import { askConnectionKey, askScopeKey, useAiKeyStore } from './keyStore.ts'
import { AssistantMessage, Composer, EditComposer, EmptyChat, UserMessage } from './messages.tsx'
import { FOLIO_ASSISTANT_ID } from './askHost.ts'
import { createServerConversationStore } from './serverStore.ts'
import { Setup } from './Setup.tsx'

const CHAT_COMPONENTS = { UserMessage, AssistantMessage, EditComposer, Empty: EmptyChat, Composer }
const MARGIN = 16
const margin = () => MARGIN
const HANDLES: { edge: ResizeEdge; label: string }[] = [
  { edge: 'n', label: 'top' },
  { edge: 's', label: 'bottom' },
  { edge: 'w', label: 'left' },
  { edge: 'e', label: 'right' },
  { edge: 'nw', label: 'top left' },
  { edge: 'ne', label: 'top right' },
  { edge: 'sw', label: 'bottom left' },
  { edge: 'se', label: 'bottom right' },
]
const GUEST_STORE = memoryConversationStore()

function isFolioAppPath(path: string): boolean {
  return path === '/'
    || path.startsWith('/docs/')
    || path.startsWith('/spaces/')
    || path.startsWith('/ask')
    || path.startsWith('/settings')
    || path.startsWith('/plugins')
    || path.startsWith('/admin/')
}

function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 720px)').matches : false,
  )
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)')
    const onChange = () => setNarrow(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return narrow
}

/** Shared body used in both the floating resizable panel AND the embedded `/ask` slot (never mounted twice). */
function AssistantSurface({
  config,
  embedded,
  open,
  requestedPage,
  onPageHandled,
  onClose,
}: {
  config: AssistantConfig
  embedded: boolean
  open: boolean
  requestedPage: { id: number; page: 'chat' | 'settings' | 'history' } | null
  onPageHandled: (id: number) => void
  onClose: () => void
}) {
  const { title, connection, page, setPage, newConversation, busy, storageError, picking } = useAskAI()
  const layout = usePanelLayout({ storageKey: `${config.storagePrefix}.${config.id}.panel`, margin })
  const narrow = useNarrowViewport()
  const movable = !embedded && !narrow && !layout.maximized
  const panelRef = useRef<HTMLElement>(null)
  const id = useId()
  const secondary = Boolean(connection) && page !== 'chat'

  useEffect(() => {
    if (!requestedPage) return
    setPage(requestedPage.page)
    onPageHandled(requestedPage.id)
  }, [requestedPage, setPage, onPageHandled])

  useEffect(() => {
    if (embedded || !open || picking || page !== 'chat') return
    const target = connection
      ? panelRef.current?.querySelector<HTMLElement>('.fl-ai-composer-input')
      : panelRef.current
    target?.focus()
  }, [embedded, open, picking, page, connection])

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (embedded || event.key !== 'Escape' || event.defaultPrevented) return
    if ((event.target as Element).closest('[data-byok="history-confirmation"]')) return
    event.preventDefault()
    onClose()
  }

  const connected = config.providers?.find(p => p.id === connection?.provider.id)
  const model = connection ? connected?.model(connection.values) ?? connection.provider.name : 'Choose a model to start'
  const status = busy ? 'Working…' : config.subtitle && connection ? `${config.subtitle} · ${model}` : model

  const body = (
    <>
      <header
        className="fl-ai-header"
        {...(movable ? { ...layout.headerProps, 'aria-describedby': `${id}-move-help` } : {})}
      >
        {movable && (
          <span id={`${id}-move-help`} className="fl-sr-only">
            Drag the header, or focus it and use arrow keys, to move the panel.
          </span>
        )}
        {secondary ? (
          <IconButton icon="arrowLeft" label="Back to chat" size="sm" disabled={busy} onClick={() => setPage('chat')} />
        ) : (
          <span className="fl-ai-mark" aria-hidden="true">
            <Icon name="sparkles" size={15} />
          </span>
        )}
        <div className="fl-ai-title">
          <h2 id={`${id}-title`}>{title}</h2>
          <span className={busy ? 'is-busy' : undefined}>{status}</span>
        </div>
        <div className="fl-ai-header-actions">
          {connection && <IconButton icon="edit" label="New conversation" size="sm" disabled={busy} onClick={newConversation} />}
          {connection && <IconButton icon="history" label="Conversations" size="sm" disabled={busy} onClick={() => setPage('history')} />}
          <IconButton icon="settings" label="Model settings" size="sm" disabled={busy} onClick={() => setPage('settings')} />
          {!embedded && !narrow && (
            <IconButton
              icon={layout.maximized ? 'collapse' : 'expand'}
              label={layout.maximized ? 'Exit full screen' : 'Maximize'}
              size="sm"
              onClick={layout.toggleMaximized}
            />
          )}
          {!embedded && <IconButton icon="close" label={`Close ${title}`} size="sm" onClick={onClose} />}
        </div>
      </header>

      {storageError && (
        <p className="fl-ai-error fl-ai-error--banner" role="alert">
          Could not persist assistant settings or conversation history.
        </p>
      )}

      {(!connection || page === 'settings') && (
        <div className="fl-ai-scroll">
          <Setup key={connection?.provider.id ?? 'none'} />
        </div>
      )}

      {connection && (
        <>
          <div className="fl-ai-chat" hidden={page !== 'chat'}>
            <AskAIThread components={CHAT_COMPONENTS} className="fl-ai-thread">
              <AskAIMessages />
              <AskAIError answers={false} className="fl-ai-error fl-ai-error--banner" />
              <Composer />
            </AskAIThread>
          </div>
          {page === 'history' && (
            <div className="fl-ai-scroll fl-ai-history">
              <AskAIHistory {...config.copy.history} />
            </div>
          )}
        </>
      )}

      {movable &&
        HANDLES.map(({ edge, label }) => (
          <button
            key={edge}
            type="button"
            className="fl-ai-resize"
            aria-label={`Resize panel from ${label}`}
            {...layout.handleProps(edge)}
          />
        ))}
    </>
  )

  if (embedded) {
    return (
      <section className="fl-ai-embedded" aria-labelledby={`${id}-title`}>
        {body}
      </section>
    )
  }

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      className="fl-ai-panel"
      hidden={!open || picking}
      aria-labelledby={`${id}-title`}
      onKeyDown={onKeyDown}
      {...layout.panelProps}
      style={{ ...(narrow ? undefined : layout.style), '--fl-ai-margin': `${MARGIN}px` } as CSSProperties}
      data-maximized={(!narrow && layout.maximized) || undefined}
      data-positioned={(movable && layout.positioned) || undefined}
      data-moving={layout.moving || undefined}
      data-resizing={layout.resizing || undefined}
    >
      {body}
    </section>
  )
}

export interface AskRootProps {
  embeddedSlot: HTMLDivElement | null
  floatingOpen: boolean
  requestedPage: { id: number; page: 'chat' | 'settings' | 'history' } | null
  onPageHandled: (id: number) => void
  onCloseFloating: () => void
}

export default function AskRoot({
  embeddedSlot,
  floatingOpen,
  requestedPage,
  onPageHandled,
  onCloseFloating,
}: AskRootProps) {
  const navigate = useNavigate()
  const { session } = useSession()
  const { activeDoc, refreshSpaces, loadTree } = useWorkspace()
  const pluginVersion = usePluginRegistryVersion()
  const narrow = useNarrowViewport()
  const { controller } = useAiKeyStore()
  const [gateway, setGateway] = useState<AiGatewayPublicConfig | null>(null)
  const [configLoaded, setConfigLoaded] = useState(false)

  const canUseAi = Boolean(session?.user && session.abilities.global.includes('ai.use'))
  const username = session?.user?.username ?? null

  // Per-mount live activeDoc accessor synced in an effect so tool identities & systemPrompt stay stable
  // without leaking closures across mounts in a module-level global.
  const [activeDocSlot] = useState(() => {
    let current: ReturnType<typeof useWorkspace>['activeDoc'] = null
    return {
      get: () => current,
      set: (next: ReturnType<typeof useWorkspace>['activeDoc']) => { current = next },
    }
  })
  useEffect(() => {
    activeDocSlot.set(activeDoc)
    return () => activeDocSlot.set(null)
  }, [activeDocSlot, activeDoc])

  const getActiveDoc = activeDocSlot.get

  const signedInUserId = session?.user?.id ?? null
  useEffect(() => {
    if (!signedInUserId) {
      queueMicrotask(() => setConfigLoaded(true))
      return
    }
    const abort = new AbortController()
    void api<AiClientConfigResponse>(AI_CONFIG_PATH, { signal: abort.signal })
      .then(res => { if (!abort.signal.aborted) setGateway(res.gateway) })
      .catch(() => undefined)
      .finally(() => { if (!abort.signal.aborted) setConfigLoaded(true) })
    return () => abort.abort()
  }, [signedInUserId])

  useEffect(() => {
    if (canUseAi) controller.start(true)
  }, [canUseAi, controller])

  const providers = useMemo(() => buildAssistantProviders(gateway), [gateway])
  const mcpServers = useMemo(() => createGatewayMcpServers(gateway), [gateway])
  const scopeKey = askScopeKey(username)
  const connectionKey = askConnectionKey(username)

  const conversationStore = useMemo(
    () => (canUseAi && username ? createServerConversationStore() : GUEST_STORE),
    [canUseAi, username],
  )

  const pageTools = useMemo(
    () => createFolioTools({ getActiveDoc, navigate, refreshSpaces, loadTree }),
    [getActiveDoc, navigate, refreshSpaces, loadTree],
  )
  const clientTools = useMemo(
    () => Object.fromEntries(Object.entries(pageTools).map(([name, entry]) => [name, entry.tool])),
    [pageTools],
  )

  // Stable system prompt (never mutates when document title changes) so LLM KV/prefix caching works.
  const systemPrompt = useMemo(() => {
    void pluginVersion
    const stockPrompt = buildFolioSystemPrompt()
    return hasHooks('ask.systemPrompt')
      ? runHook('ask.systemPrompt', stockPrompt, prompt => prompt)
      : stockPrompt
  }, [pluginVersion])

  const pageReaders = useMemo(() => {
    const base = { [PAGE_DATA_READER]: readPageData }
    return { ...base, [PAGE_PARTS_READER]: pagePartsReader(base) }
  }, [])

  const onOpenLink = useCallback(
    (href: string, event: React.MouseEvent<HTMLElement>) => {
      if (isFolioAppPath(href)) {
        event.preventDefault()
        navigate(href)
      }
    },
    [navigate],
  )

  const limits = activeDoc ? BUILD_LIMITS : ASK_LIMITS

  const config: AssistantConfig = useMemo(
    () => ({
      id: FOLIO_ASSISTANT_ID,
      storagePrefix: scopeKey,
      title: activeDoc ? 'Folio AI · Document Studio' : 'Ask Folio AI',
      subtitle: activeDoc ? activeDoc.title : 'Workspace Knowledge & Tools',
      systemPrompt,
      providers,
      tools: pageTools,
      workspace: true,
      images: true,
      addFromPage: true,
      isPage: isFolioAppPath,
      onOpenLink,
      ...limits,
      copy: activeDoc
        ? {
            heading: `Co-author "${activeDoc.title}"`,
            intro:
              'Ask questions across your workspace, attach parts of the page or screenshots, or ask me to edit this document directly or via Tracked Suggestions.',
            placeholder: 'Ask about this doc, workspace, or request an edit…',
            suggestions: [
              { label: 'Summarize this document & key decisions', prompt: 'Read the open draft and summarize its key points and decisions concisely.' },
              { label: 'Polish clarity as Tracked Suggestions', prompt: 'Read the open draft and propose clarity and conciseness improvements as Tracked Suggestions.' },
              { label: 'Find related docs across English & Chinese', prompt: 'Search the workspace for documents related to this open draft and link them.' },
            ],
            history: {
              title: 'Conversations',
              description: 'Saved across your Folio sessions.',
              empty: 'No past conversations yet.',
            },
          }
        : {
            heading: 'Ask Folio AI',
            intro:
              'Search across authorized English & Chinese documents, inspect spaces and versions, run JS calculations in the virtual workspace, or pick any element on the page.',
            placeholder: 'Ask anything about your docs, or attach a page region…',
            suggestions: [
              { label: 'What knowledge spaces and key docs exist?', prompt: 'List the spaces I can access and summarize the main guides or RFCs.' },
              { label: 'What is our remote work & reimbursement policy?', prompt: 'Search our docs for remote work and reimbursement policies (including Chinese guides) and summarize them.' },
              { label: 'Draft a new Engineering RFC document', prompt: 'Create a structured Engineering RFC document in my Personal Space with context, goals, architecture, and rollout sections.' },
            ],
            history: {
              title: 'Conversations',
              description: 'Saved across your Folio sessions.',
              empty: 'No past conversations yet.',
            },
          },
    }),
    [scopeKey, activeDoc, systemPrompt, providers, pageTools, onOpenLink, limits],
  )

  const navigated = useCallback(() => {
    if (narrow && !embeddedSlot) onCloseFloating()
  }, [narrow, embeddedSlot, onCloseFloating])

  const contextValue = useMemo(
    () => ({ config, providers, navigated }),
    [config, providers, navigated],
  )

  if (!canUseAi || !configLoaded) return null

  const portalTarget = embeddedSlot ?? (typeof document !== 'undefined' ? document.body : null)

  return (
    <AskAIProvider
      key={scopeKey}
      providers={providers}
      mcpServers={mcpServers}
      clientTools={clientTools}
      workspace
      images
      pageContext
      pageReaders={pageReaders}
      systemPrompt={systemPrompt}
      storageKey={`${scopeKey}.${FOLIO_ASSISTANT_ID}`}
      connectionKey={connectionKey}
      conversationStore={conversationStore}
      title={config.title}
      maxSteps={limits.maxSteps}
      maxOutputTokens={limits.maxOutputTokens}
      maxToolCalls={limits.maxToolCalls}
    >
      <AssistantContext.Provider value={contextValue}>
        {portalTarget &&
          createPortal(
            <AssistantSurface
              config={config}
              embedded={embeddedSlot !== null}
              open={floatingOpen}
              requestedPage={requestedPage}
              onPageHandled={onPageHandled}
              onClose={onCloseFloating}
            />,
            portalTarget,
          )}
      </AssistantContext.Provider>
    </AskAIProvider>
  )
}
