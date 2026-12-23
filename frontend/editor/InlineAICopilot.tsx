import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { InlineAiAction } from '#shared/ai.ts'
import type { AiRun } from '../ai/run.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { loadSavedConnection, useAiKeyStore } from '../assistant/keyStore.ts'
import { useSession } from '../session/SessionProvider.tsx'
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
  documentTitle,
  selectedText,
  surroundingText,
  canSuggest,
  canWrite,
  onApply,
}: {
  open: boolean
  onClose: () => void
  documentTitle: string
  selectedText: string
  surroundingText: string
  canSuggest: boolean
  canWrite: boolean
  onApply: (text: string, mode: 'suggest' | 'replace' | 'insert') => boolean | void
}) {
  const { session } = useSession()
  const { openFloating } = useAskHost()
  const { state: keyState } = useAiKeyStore()
  const [customPrompt, setCustomPrompt] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const runRef = useRef<AiRun | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const username = session?.user?.username ?? null
  const hasSavedModel = Boolean(
    (keyState.status === 'ready' && keyState.key.model)
    || loadSavedConnection(username)?.values?.model,
  )

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      runRef.current?.cancel()
    }
  }, [open])

  useEffect(() => () => {
    abortRef.current?.abort()
    runRef.current?.cancel()
  }, [])

  const stopGeneration = () => {
    abortRef.current?.abort()
    runRef.current?.cancel()
    setStreaming(false)
  }

  const runAction = async (action: InlineAiAction, promptText?: string) => {
    abortRef.current?.abort()
    runRef.current?.cancel()
    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)
    setError(null)
    setOutput('')

    const instruction = QUICK_ACTIONS.find(a => a.id === action)?.instruction
      ?? 'Follow the user instruction carefully and return clean Markdown.'
    const userParts = [
      documentTitle ? `Document title: ${documentTitle}` : '',
      promptText ? `User instruction: ${promptText}` : '',
      selectedText ? `Selected text:\n"""\n${selectedText.slice(0, 12_000)}\n"""` : '',
      surroundingText ? `Surrounding document context:\n"""\n${surroundingText.slice(0, 10_000)}\n"""` : '',
    ].filter(Boolean)

    try {
      const { runAi } = await import('../ai/host.ts')
      const run = await runAi(
        {
          instructions: `You are Folio's inline Markdown writing copilot. ${instruction} Never wrap the entire response in an outer markdown code fence.`,
          prompt: userParts.join('\n\n') || 'Generate helpful Markdown content.',
          maxSteps: 1,
          maxToolCalls: 0,
          maxOutputTokens: 3000,
        },
        controller.signal,
      )
      runRef.current = run

      let acc = ''
      for await (const ev of run.events) {
        if (ev.type === 'text-delta') {
          acc += ev.text
          setOutput(acc)
        }
      }
      const final = await run.result
      if (final.status === 'unavailable') {
        setError(
          final.reason === 'noKey'
            ? 'Connect a model in Ask AI Setup first to use Inline Copilot.'
            : final.reason === 'notAllowed'
              ? 'Your account does not have the ai.use capability.'
              : 'Please sign in to use Inline Copilot.',
        )
      } else if (final.status === 'failed') {
        setError(final.error ?? 'Inline AI request failed.')
      } else if (final.text && !acc) {
        setOutput(final.text)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Inline AI request failed.')
      }
    } finally {
      if (abortRef.current === controller) setStreaming(false)
    }
  }

  return (
    <Modal open={open} onClose={() => { stopGeneration(); onClose() }} title="Inline AI Writing Copilot" wide>
      {!hasSavedModel && (
        <Alert tone="info">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span>Connect a model once in Folio AI Setup to power Ask AI, Inline Copilot, and plugins directly from your browser.</span>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onClose()
                openFloating({ page: 'settings' })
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
        {streaming ? (
          <Button variant="danger" icon="close" onClick={stopGeneration}>
            Stop
          </Button>
        ) : (
          <Button
            variant="primary"
            icon="sparkles"
            disabled={!customPrompt.trim()}
            onClick={() => void runAction('custom', customPrompt.trim())}
          >
            Generate
          </Button>
        )}
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {(streaming || output) && (
        <div className="fl-card" style={{ maxHeight: 320, overflowY: 'auto' }}>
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
                if (onApply(output, 'suggest') !== false) {
                  toast.success('Applied as Tracked Suggestion')
                  onClose()
                }
              }}
            >
              Apply as Tracked Suggestion
            </Button>
          )}
          {canWrite && selectedText && (
            <Button
              onClick={() => {
                if (onApply(output, 'replace') !== false) {
                  toast.success('Replaced selection')
                  onClose()
                }
              }}
            >
              Replace selection
            </Button>
          )}
          {canWrite && (
            <Button
              onClick={() => {
                if (onApply(output, 'insert') !== false) {
                  toast.success('Inserted into document')
                  onClose()
                }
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
