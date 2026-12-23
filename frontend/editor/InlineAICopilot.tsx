import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { AI_INLINE_PATH, type AiStreamEvent, type InlineAiAction } from '#shared/ai.ts'
import { rawFetch } from '../api.ts'
import { Alert, Button, CopyButton, MarkdownText, Modal } from '../ui/index.ts'

const QUICK_ACTIONS: readonly { id: InlineAiAction; label: string }[] = [
  { id: 'polish', label: 'Polish & clarify' },
  { id: 'summarize', label: 'Summarize' },
  { id: 'action-items', label: 'Extract action items' },
  { id: 'fix-grammar', label: 'Fix grammar' },
  { id: 'shorter', label: 'Make shorter' },
  { id: 'longer', label: 'Expand detail' },
  { id: 'translate-zh', label: 'Translate → 中文' },
  { id: 'translate-en', label: 'Translate → English' },
  { id: 'continue', label: 'Continue writing' },
  { id: 'outline', label: 'Generate outline' },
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
          const ev = JSON.parse(line.slice(5).trim()) as AiStreamEvent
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
