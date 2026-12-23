import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  AI_CHAT_PATH,
  AI_CONVERSATIONS_PATH,
  AI_STATUS_PATH,
  type AiStatusResponse,
  type AiStreamEvent,
  type AskCitation,
  type AskConversation,
  type AskMessage,
  type AskPatchProposal,
  type AskToolCallTrace,
} from '#shared/ai.ts'
import { api, rawFetch } from '../api.ts'
import { hasHooks, runHook } from '../plugins/registry.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { Alert, Badge, Button, Icon, IconButton, MarkdownText, Modal } from '../ui/index.ts'

function makeId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `conv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export function AskAIPanel({ fullPage = false }: { fullPage?: boolean }) {
  const navigate = useNavigate()
  const { askDocContext, setAskOpen } = useWorkspace()
  const [status, setStatus] = useState<AiStatusResponse | null>(null)
  const [conversations, setConversations] = useState<AskConversation[]>([])
  const [activeId, setActiveId] = useState<string>(() => makeId())
  const [messages, setMessages] = useState<AskMessage[]>([])
  const [scope, setScope] = useState<'all' | 'document'>(askDocContext ? 'document' : 'all')
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const loadMeta = useCallback(async () => {
    const [st, convs] = await Promise.all([
      api<AiStatusResponse>(AI_STATUS_PATH).catch(() => null),
      api<{ conversations: AskConversation[] }>(AI_CONVERSATIONS_PATH).catch(() => ({ conversations: [] })),
    ])
    setStatus(st)
    setConversations(convs.conversations)
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadMeta() })
    return () => { active = false }
  }, [loadMeta])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages])

  const persistConversation = async (id: string, nextMessages: AskMessage[]) => {
    const firstUser = nextMessages.find(m => m.role === 'user')?.content ?? 'New conversation'
    const title = firstUser.slice(0, 80)
    await api(`${AI_CONVERSATIONS_PATH}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { title, documentId: askDocContext?.documentId ?? null, messages: nextMessages },
    }).catch(() => undefined)
    void loadMeta()
  }

  const sendPrompt = async (promptText?: string) => {
    const text = (promptText ?? input).trim()
    if (!text || streaming) return
    setInput('')
    setError(null)

    const userMsg: AskMessage = { id: makeId(), role: 'user', content: text, createdAt: new Date().toISOString() }
    const assistantId = makeId()
    const assistantMsg: AskMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      toolCalls: [],
      citations: [],
      patches: [],
    }
    const baseHistory = messages.map(m => ({ role: m.role, content: m.content }))
    const initialList = [...messages, userMsg, assistantMsg]
    setMessages(initialList)
    setStreaming(true)

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    let accText = ''
    let accTools: AskToolCallTrace[] = []
    let accCitations: AskCitation[] = []
    let accPatches: AskPatchProposal[] = []

    const updateAssistant = () => {
      setMessages(prev =>
        prev.map(m =>
          m.id === assistantId
            ? { ...m, content: accText, toolCalls: [...accTools], citations: [...accCitations], patches: [...accPatches] }
            : m,
        ),
      )
    }

    try {
      const systemPromptExtra = hasHooks('ask.systemPrompt')
        ? runHook('ask.systemPrompt', '', s => s)
        : ''

      const response = await rawFetch(AI_CHAT_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: activeId,
          prompt: text,
          history: baseHistory,
          scope: askDocContext && scope === 'document' ? 'document' : 'all',
          documentId: askDocContext?.documentId,
          ...(systemPromptExtra && { systemPromptExtra }),
        }),
        signal: controller.signal,
      })

      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? `Ask AI failed (${response.status})`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''
        for (const frame of frames) {
          const line = frame.trim()
          if (!line.startsWith('data:')) continue
          const ev = JSON.parse(line.slice(5).trim()) as AiStreamEvent
          if (ev.type === 'text-delta') {
            accText += ev.text
            updateAssistant()
          } else if (ev.type === 'tool-start') {
            accTools = [...accTools, { id: ev.id, name: ev.name, input: ev.input }]
            updateAssistant()
          } else if (ev.type === 'tool-end') {
            accTools = accTools.map(t => (t.id === ev.id ? { ...t, output: ev.output, error: ev.error } : t))
            updateAssistant()
          } else if (ev.type === 'citation') {
            if (!accCitations.some(c => c.documentId === ev.citation.documentId)) {
              accCitations = [...accCitations, ev.citation]
              updateAssistant()
            }
          } else if (ev.type === 'patch') {
            accPatches = [...accPatches, ev.patch]
            updateAssistant()
          } else if (ev.type === 'error') {
            setError(ev.error)
          }
        }
      }

      const finalMessages = initialList.map(m =>
        m.id === assistantId
          ? { ...m, content: accText, toolCalls: accTools, citations: accCitations, patches: accPatches }
          : m,
      )
      setMessages(finalMessages)
      void persistConversation(activeId, finalMessages)
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'AI request failed')
      }
    } finally {
      setStreaming(false)
    }
  }

  return (
    <div className="fl-chat" style={fullPage ? { height: 'calc(100dvh - 50px)' } : undefined}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid var(--fl-border)', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {askDocContext && (
            <select
              className="fl-select"
              style={{ height: 26, fontSize: '0.78rem', width: 'auto' }}
              value={scope}
              onChange={e => setScope(e.target.value as 'all' | 'document')}
            >
              <option value="document">This doc: {askDocContext.title.slice(0, 22)}</option>
              <option value="all">All authorized docs</option>
            </select>
          )}
          {!askDocContext && <Badge tone="accent">Workspace Knowledge AI</Badge>}
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <Button size="sm" variant="ghost" icon="history" onClick={() => setShowHistory(h => !h)}>
            History ({conversations.length})
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            onClick={() => {
              abortRef.current?.abort()
              setActiveId(makeId())
              setMessages([])
              setShowHistory(false)
              setError(null)
            }}
          >
            New
          </Button>
        </div>
      </div>

      {status && !status.ready && (
        <div style={{ padding: '10px 12px' }}>
          <Alert tone="warning">
            AI provider not configured yet. Set <code>AI_API_URL</code>/<code>AI_API_KEY</code>/<code>AI_MODEL</code> on the server or configure your own API key in{' '}
            <button
              type="button"
              style={{ background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}
              onClick={() => { setAskOpen(false); navigate('/settings') }}
            >
              Settings → AI
            </button>.
          </Alert>
        </div>
      )}

      {showHistory ? (
        <div className="fl-chat__messages">
          {conversations.length === 0 ? (
            <p className="fl-muted fl-small">No saved conversations yet.</p>
          ) : (
            conversations.map(conv => (
              <div
                key={conv.id}
                className="fl-card"
                style={{ padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                onClick={() => {
                  setActiveId(conv.id)
                  setMessages(conv.messages)
                  setShowHistory(false)
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="fl-truncate" style={{ fontWeight: 560, fontSize: '0.86rem' }}>{conv.title}</div>
                  <div className="fl-faint" style={{ fontSize: '0.74rem' }}>{conv.messages.length} messages</div>
                </div>
                <IconButton
                  icon="trash"
                  label="Delete conversation"
                  size="sm"
                  onClick={async e => {
                    e.stopPropagation()
                    await api(`${AI_CONVERSATIONS_PATH}/${encodeURIComponent(conv.id)}`, { method: 'DELETE' })
                    await loadMeta()
                  }}
                />
              </div>
            ))
          )}
        </div>
      ) : (
        <div ref={listRef} className="fl-chat__messages">
          {messages.length === 0 && (
            <div style={{ padding: '24px 8px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name="sparkles" size={18} style={{ color: 'var(--fl-accent)' }} />
                <strong>Ask Folio AI</strong>
              </div>
              <p className="fl-muted fl-small">
                Ask questions across your authorized Wiki spaces and documents (in English or Chinese), summarize specs, or request targeted hunk edits.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {[
                  'Summarize the key points of this workspace and recent RFCs',
                  'What is our remote work reimbursement policy?',
                  'Propose a concise TL;DR section for the top of this document',
                ].map(sample => (
                  <Button key={sample} size="sm" onClick={() => void sendPrompt(sample)} style={{ justifyContent: 'flex-start' }}>
                    {sample}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {messages.map(msg => (
            <div key={msg.id} className={`fl-chat__bubble fl-chat__bubble--${msg.role}`}>
              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <details style={{ marginBottom: 8, fontSize: '0.78rem', color: 'var(--fl-text-muted)' }}>
                  <summary style={{ cursor: 'pointer' }}>Used {msg.toolCalls.length} workspace tool(s)</summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                    {msg.toolCalls.map(tc => (
                      <div key={tc.id} style={{ padding: '4px 8px', borderRadius: 6, background: 'var(--fl-bg-subtle)' }}>
                        <code>{tc.name}</code>({JSON.stringify(tc.input)})
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {msg.role === 'assistant' ? (
                msg.content ? <MarkdownText content={msg.content} /> : <span className="fl-shimmer">Searching workspace &amp; thinking…</span>
              ) : (
                <span>{msg.content}</span>
              )}

              {msg.patches && msg.patches.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {msg.patches.map((p, idx) => (
                    <div key={idx} className="fl-card" style={{ padding: 10, background: 'var(--fl-bg-subtle)' }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: 6 }}>Proposed Edit: {p.summary}</div>
                      <pre style={{ margin: '0 0 8px', fontSize: '0.75rem', maxHeight: 160, overflow: 'auto' }}>{p.patch}</pre>
                      {askDocContext?.documentId === p.documentId && askDocContext.onApplyPatch && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Button size="sm" variant="primary" icon="suggest" onClick={() => askDocContext.onApplyPatch?.(p.patch, true)}>
                            Apply as Tracked Suggestion
                          </Button>
                          <Button size="sm" onClick={() => askDocContext.onApplyPatch?.(p.patch, false)}>
                            Apply directly
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {msg.citations.map(c => (
                    <button
                      key={c.documentId}
                      type="button"
                      className="fl-btn fl-btn--sm"
                      onClick={() => {
                        setAskOpen(false)
                        navigate(`/docs/${c.documentId}`)
                      }}
                    >
                      <Icon name="file" size={12} />
                      <span>{c.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
      )}

      <div className="fl-chat__composer">
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="fl-input"
            placeholder="Ask Folio AI anything about your docs…"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendPrompt() } }}
          />
          {streaming ? (
            <Button variant="danger" onClick={() => abortRef.current?.abort()}>Stop</Button>
          ) : (
            <Button variant="primary" icon="send" disabled={!input.trim()} onClick={() => void sendPrompt()}>
              Ask
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function AskAIDrawer() {
  const { askOpen, setAskOpen } = useWorkspace()
  return (
    <Modal open={askOpen} onClose={() => setAskOpen(false)} title="Ask Folio AI" variant="drawer">
      <div style={{ margin: '-16px -18px', height: 'calc(100dvh - 58px)' }}>
        <AskAIPanel />
      </div>
    </Modal>
  )
}
