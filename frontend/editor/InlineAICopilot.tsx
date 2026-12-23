import { useRef, useState } from 'react'
import { streamText } from 'ai'
import { useAskAI } from '@kevinwang15/byok-ai'
import { toast } from 'sonner'
import { AI_INLINE_PATH, type InlineAiAction, type InlineAiStreamEvent } from '#shared/ai.ts'
import { rawFetch } from '../api.ts'
import { FOLIO_ASSISTANT_ID, openAssistant } from '../assistant/owner.ts'
import { Alert, Button, CopyButton, MarkdownText, Modal } from '../ui/index.ts'

const QUICK_ACTIONS: readonly { id: InlineAiAction; label: string; instruction: string }[] = [
  { id: 'polish', label: 'Polish & clarify', instruction: 'Rewrite the selected text so it is clearer, more concise, and better structured while preserving all facts. Return only the improved Markdown.' },
  { id: 'summarize', label: 'Summarize', instruction: 'Produce a concise, structured summary in Markdown highlighting key points and conclusions. Match the document language.' },
  { id: 'action-items', label: 'Extract action items', instruction: 'Extract every concrete action item, owner (if mentioned), and next step as a Markdown task checklist (`- [ ] ...`). Match the document language.' },
  { id: 'fix-grammar', label: 'Fix grammar', instruction: 'Fix grammar, spelling, punctuation, and awkward phrasing while preserving meaning and Markdown formatting. Return only the corrected Markdown.' },
  { id: 'shorter', label: 'Make shorter', instruction: 'Make the selected text noticeably more concise without losing essential facts. Return only the shortened Markdown.' },
  { id: 'longer', label: 'Expand detail', instruction: 'Expand the selected text with helpful detail and clear structure. Return only the expanded Markdown.' },
  { id: 'translate-zh', label: 'Translate → 中文', instruction: 'Translate into natural, idiomatic Simplified Chinese (简体中文) while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.' },
  { id: 'translate-en', label: 'Translate → English', instruction: 'Translate into natural, idiomatic English while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.' },
  { id: 'continue', label: 'Continue writing', instruction: 'Continue writing seamlessly from where the text ends, matching tone, structure, and language. Return only the new continuation in Markdown.' },
  { id: 'outline', label: 'Generate outline', instruction: 'Generate a clean, well-structured Markdown outline with headings and brief bullet points. Match the document language.' },
]

export function InlineAICopilot({
  open,
  onClose,
  documentId,
  documentTitle,
  selectedText,
  surroundingText,
  canSuggest,
  canWrite,
  onApply,
}: {
  open: boolean
  onClose: () => void
  documentId: string
  documentTitle: string
  selectedText: string
  surroundingText: string
  canSuggest: boolean
  canWrite: boolean
  onApply: (text: string, mode: 'suggest' | 'replace' | 'insert') => void
}) {
  const { connection, setPage } = useAskAI()
  const [customPrompt, setCustomPrompt] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const runAction = async (action: InlineAiAction, promptText?: string) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)
    setError(null)
    setOutput('')

    try {
      // Prefer the user's active `@kevinwang15/byok-ai` model directly in the browser so one key serves everything!
      if (connection) {
        const model = connection.provider.createModel(connection.values)
        const instruction = QUICK_ACTIONS.find(a => a.id === action)?.instruction
          ?? 'Follow the user instruction carefully and return clean Markdown.'
        const userParts = [
          documentTitle ? `Document title: ${documentTitle}` : '',
          promptText ? `User instruction: ${promptText}` : '',
          selectedText ? `Selected text:\n"""\n${selectedText.slice(0, 12_000)}\n"""` : '',
          surroundingText ? `Surrounding document context:\n"""\n${surroundingText.slice(0, 10_000)}\n"""` : '',
        ].filter(Boolean)

        const result = streamText({
          model,
          system: `You are Folio's inline Markdown writing copilot. ${instruction} Never wrap the entire response in an outer markdown code fence.`,
          prompt: userParts.join('\n\n') || 'Generate helpful Markdown content.',
          abortSignal: controller.signal,
        })

        let acc = ''
        for await (const delta of result.textStream) {
          acc += delta
          setOutput(acc)
        }
        return
      }

      // Fallback to server-side `/api/ai/inline` if the user configured server AI or Settings -> AI
      const response = await rawFetch(AI_INLINE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          documentId,
          documentTitle,
          selectedText: selectedText || undefined,
          surroundingText: surroundingText.slice(0, 6000),
          customPrompt: promptText || undefined,
        }),
        signal: controller.signal,
      })

      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? `AI request failed (${response.status})`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let acc = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n\n')
        buffer = lines.pop() ?? ''
        for (const chunk of lines) {
          const line = chunk.trim()
          if (!line.startsWith('data:')) continue
          const ev = JSON.parse(line.slice(5).trim()) as InlineAiStreamEvent
          if (ev.type === 'text-delta') {
            acc += ev.text
            setOutput(acc)
          } else if (ev.type === 'error') {
            setError(ev.error)
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Inline AI request failed')
      }
    } finally {
      setStreaming(false)
    }
  }

  return (
    <Modal open={open} onClose={() => { abortRef.current?.abort(); onClose() }} title="Inline AI Writing Copilot" wide>
      {!connection && (
        <Alert tone="info">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span>Connect a BYOK or workspace model in Folio AI once to power both Ask AI and Inline Copilot.</span>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onClose()
                setPage('settings')
                openAssistant(FOLIO_ASSISTANT_ID)
              }}
            >
              Connect Model
            </Button>
          </div>
        </Alert>
      )}

      {selectedText && (
        <div className="fl-card" style={{ padding: 10, background: 'var(--fl-bg-subtle)' }}>
          <div className="fl-faint" style={{ fontSize: '0.74rem', marginBottom: 4 }}>Selected context</div>
          <div style={{ fontSize: '0.84rem', maxHeight: 80, overflowY: 'auto' }}>{selectedText}</div>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {QUICK_ACTIONS.map(item => (
          <Button
            key={item.id}
            size="sm"
            disabled={streaming}
            onClick={() => void runAction(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <input
          className="fl-input"
          placeholder="Or describe what to write, rewrite, or translate…"
          value={customPrompt}
          onChange={e => setCustomPrompt(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && customPrompt.trim() && !streaming) {
              void runAction('custom', customPrompt.trim())
            }
          }}
        />
        <Button
          variant="primary"
          icon="sparkles"
          busy={streaming}
          disabled={!customPrompt.trim()}
          onClick={() => void runAction('custom', customPrompt.trim())}
        >
          Generate
        </Button>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {(streaming || output) && (
        <div className="fl-card" style={{ maxHeight: 300, overflowY: 'auto' }}>
          {streaming && !output ? (
            <span className="fl-shimmer">Generating response…</span>
          ) : (
            <MarkdownText content={output} />
          )}
        </div>
      )}

      {output && !streaming && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <CopyButton value={output} />
          {canSuggest && (
            <Button
              variant="primary"
              icon="suggest"
              onClick={() => {
                onApply(output, 'suggest')
                toast.success('Applied as Tracked Suggestion')
                onClose()
              }}
            >
              Apply as Tracked Suggestion
            </Button>
          )}
          {canWrite && selectedText && (
            <Button
              onClick={() => {
                onApply(output, 'replace')
                toast.success('Replaced selection')
                onClose()
              }}
            >
              Replace selection
            </Button>
          )}
          {canWrite && (
            <Button
              onClick={() => {
                onApply(output, 'insert')
                toast.success('Inserted into document')
                onClose()
              }}
            >
              Insert below
            </Button>
          )}
        </div>
      )}
    </Modal>
  )
}
