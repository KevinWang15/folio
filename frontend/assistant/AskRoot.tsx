import { msg } from '../i18n/messages.ts'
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
import { notify } from '../lib/notify.ts'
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
import { ProviderMark } from './ProviderMark.tsx'
import { Setup } from './Setup.tsx'

const CHAT_COMPONENTS = { UserMessage, AssistantMessage, EditComposer, Empty: EmptyChat, Composer }
const MARGIN = 16
const margin = () => MARGIN
const HANDLES: { edge: ResizeEdge; label: string }[] = [
  { edge: 'n', get label() { return msg('top') } },
  { edge: 's', get label() { return msg('bottom') } },
  { edge: 'w', get label() { return msg('left') } },
  { edge: 'e', get label() { return msg('right') } },
  { edge: 'nw', get label() { return msg('top left') } },
  { edge: 'ne', get label() { return msg('top right') } },
  { edge: 'sw', get label() { return msg('bottom left') } },
  { edge: 'se', get label() { return msg('bottom right') } },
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

// Stay mounted across portal moves so reopening a failed conversation won't replay a toast.
function AssistantNotices() {
  const { error, text } = useAskAI()
  useEffect(() => {
    if (error?.reason === 'failed') {
      const status = error.status ? ` (HTTP ${error.status})` : ''
      notify.error(msg('AI request failed{status}. See the conversation for details.', { status }))
    } else if (error?.reason === 'connectionLost' || error?.reason === 'empty' || error?.reason === 'attachmentFailed') {
      notify.error(text.problem(error))
    }
  }, [error, text])
  return null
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
  const showHeader = !embedded || Boolean(connection)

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
  const model = connection ? connected?.model(connection.values) ?? connection.provider.name : null
  const headerTitle = embedded && model ? model : title
  const subtitle = config.subtitle && model ? `${config.subtitle} · ${model}` : model
  const status = busy ? msg('Working…') : embedded ? null : subtitle

  const body = (
    <>
      <header
        hidden={!showHeader}
        className="fl-ai-header"
        {...(movable ? { ...layout.headerProps, 'aria-describedby': `${id}-move-help` } : {})}
      >
        {movable && (
          <span id={`${id}-move-help`} className="fl-sr-only">
            {msg('Drag the header, or focus it and use arrow keys, to move the panel.')}</span>
        )}
        {secondary ? (
          <IconButton icon="arrowLeft" label={msg('Back to chat')} size="sm" disabled={busy} onClick={() => setPage('chat')} />
        ) : embedded && connection ? (
          <ProviderMark provider={connection.provider.id} />
        ) : (
          <span className="fl-ai-mark" aria-hidden="true">
            <Icon name="sparkles" size={15} />
          </span>
        )}
        <div className="fl-ai-title">
          <h2 id={`${id}-title`} className="fl-truncate">{headerTitle}</h2>
          {status && <span className={busy ? 'is-busy' : undefined}>{status}</span>}
        </div>
        <div className="fl-ai-header-actions">
          {connection && <IconButton icon="edit" label={msg('New conversation')} size="sm" disabled={busy} onClick={newConversation} />}
          {connection && <IconButton icon="history" label={msg('Conversations')} size="sm" disabled={busy} onClick={() => setPage('history')} />}
          {connection && <IconButton icon="settings" label={msg('Model settings')} size="sm" disabled={busy} onClick={() => setPage('settings')} />}
          {!embedded && !narrow && (
            <IconButton
              icon={layout.maximized ? 'collapse' : 'expand'}
              label={layout.maximized ? msg('Exit full screen') : msg('Maximize')}
              size="sm"
              onClick={layout.toggleMaximized}
            />
          )}
          {!embedded && <IconButton icon="close" label={msg('Close {title}', { title })} size="sm" onClick={onClose} />}
        </div>
      </header>

      {storageError && (
        <p className="fl-ai-error fl-ai-error--banner" role="alert">
          {msg('Could not persist assistant settings or conversation history.')}</p>
      )}

      {(!connection || page === 'settings') && (
        <div className="fl-ai-scroll fl-ai-setup-scroll">
          <Setup key={connection?.provider.id ?? 'none'} active={embedded || open} />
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
            aria-label={msg('Resize panel from {label}', { label })}
            {...layout.handleProps(edge)}
          />
        ))}
    </>
  )

  if (embedded) {
    return (
      <section className="fl-ai-embedded" aria-label={title}>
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
  const { session, updateSettings } = useSession()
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
    () => createFolioTools({ getActiveDoc, navigate, refreshSpaces, loadTree, updateSettings }),
    [getActiveDoc, navigate, refreshSpaces, loadTree, updateSettings],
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
      title: activeDoc ? msg('Folio AI · Document Studio') : msg('Ask Folio AI'),
      subtitle: activeDoc?.title,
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
            heading: msg('Co-author "{title}"', { title: activeDoc.title }),
            intro: msg('Ask about this document or suggest edits for review.'),
            placeholder: msg('Ask or request an edit…'),
            suggestions: [
              { icon: 'outline', label: msg('Summarize key decisions'), prompt: 'Read the open draft and summarize its key points and decisions concisely.' },
              { icon: 'suggest', label: msg('Suggest clearer wording'), prompt: 'Read the open draft and propose clarity and conciseness improvements as Tracked Suggestions.' },
              { icon: 'search', label: msg('Find related documents'), prompt: 'Search the workspace for documents related to this open draft and link them.' },
            ],
            history: {
              title: msg('Conversations'),
              description: msg('Saved across your Folio sessions.'),
              empty: msg('No past conversations yet.'),
            },
          }
        : {
            heading: msg('What would you like to work on?'),
            intro: msg('Ask about your documents, attach a screenshot, or start a draft.'),
            placeholder: msg('Ask about your docs…'),
            suggestions: [
              { icon: 'book', label: msg('Explore my spaces'), prompt: 'List the spaces I can access and summarize the main guides or RFCs.' },
              { icon: 'search', label: msg('Find remote work policies'), prompt: 'Search our docs for remote work and reimbursement policies (including Chinese guides) and summarize them.' },
              { icon: 'edit', label: msg('Draft an engineering RFC'), prompt: 'Create a structured Engineering RFC document in my Personal Space with context, goals, architecture, and rollout sections.' },
            ],
            history: {
              title: msg('Conversations'),
              description: msg('Saved across your Folio sessions.'),
              empty: msg('No past conversations yet.'),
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
      <AssistantNotices />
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
