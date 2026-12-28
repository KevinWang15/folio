import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState } from 'react'
import type { InlineAiAction } from '#shared/ai.ts'
import type { AiRun } from '../ai/run.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { loadSavedConnection, useAiKeyStore } from '../assistant/keyStore.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Button, CopyButton, MarkdownText, Modal } from '../ui/index.ts'

const QUICK_ACTIONS: readonly { id: InlineAiAction; label: string; instruction: string }[] = [
  { id: 'polish', get label() { return msg('Polish & clarify') }, instruction: 'Rewrite the selected text so it is clearer, more concise, and better structured while preserving all facts. Return only the improved Markdown.' },
  { id: 'summarize', get label() { return msg('Summarize') }, instruction: 'Produce a concise, structured summary in Markdown highlighting key points and conclusions. Match the document language.' },
  { id: 'action-items', get label() { return msg('Extract action items') }, instruction: 'Extract every concrete action item, owner (if mentioned), and next step as a Markdown task checklist (`- [ ] ...`). Match the document language.' },
  { id: 'fix-grammar', get label() { return msg('Fix grammar') }, instruction: 'Fix grammar, spelling, punctuation, and awkward phrasing while preserving meaning and Markdown formatting. Return only the corrected Markdown.' },
  { id: 'shorter', get label() { return msg('Make shorter') }, instruction: 'Make the selected text noticeably more concise without losing essential facts. Return only the shortened Markdown.' },
  { id: 'longer', get label() { return msg('Expand detail') }, instruction: 'Expand the selected text with helpful detail and clear structure. Return only the expanded Markdown.' },
  { id: 'translate-zh', get label() { return msg('Translate → 中文') }, instruction: 'Translate into natural, idiomatic Simplified Chinese (简体中文) while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.' },
  { id: 'translate-en', get label() { return msg('Translate → English') }, instruction: 'Translate into natural, idiomatic English while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.' },
  { id: 'continue', get label() { return msg('Continue writing') }, instruction: 'Continue writing seamlessly from where the text ends, matching tone, structure, and language. Return only the new continuation in Markdown.' },
  { id: 'outline', get label() { return msg('Generate outline') }, instruction: 'Generate a clean, well-structured Markdown outline with headings and brief bullet points. Match the document language.' },
]

interface CopilotBodyProps {
  onClose: () => void
  documentTitle: string
  selectedText: string
  surroundingText: string
  canSuggest: boolean
  canWrite: boolean
  onApply: (text: string, mode: 'suggest' | 'replace' | 'insert') => boolean | void
}

function InlineAICopilotBody({
  onClose,
  documentTitle,
  selectedText,
  surroundingText,
  canSuggest,
  canWrite,
  onApply,
}: CopilotBodyProps) {
  const { session, canGlobal } = useSession()
  const { openFloating } = useAskHost()
  const { state: keyState, controller: keyController } = useAiKeyStore()
  const [customPrompt, setCustomPrompt] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [lastRun, setLastRun] = useState<{ action: InlineAiAction; prompt?: string } | null>(null)
  const runRef = useRef<AiRun | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const canUseAi = Boolean(session?.user && canGlobal('ai.use'))
  const username = session?.user?.username ?? null

  // Hydrate server-stored AI keys on fresh browsers even if the user hasn't opened Ask AI yet.
  useEffect(() => {
    if (canUseAi) keyController.start(true)
  }, [canUseAi, keyController])

  useEffect(() => () => {
    abortRef.current?.abort()
    runRef.current?.cancel()
  }, [])

  const keysLoading = keyState.status === 'loading' || (canUseAi && keyState.status === 'idle')
  const hasSavedModel = Boolean(
    (keyState.status === 'ready' && keyState.key.model)
    || loadSavedConnection(username)?.values?.model,
  )

  const stopGeneration = () => {
    abortRef.current?.abort()
    runRef.current?.cancel()
    setStreaming(false)
  }

  const runAction = async (action: InlineAiAction, promptText?: string) => {
    if (abortRef.current && !abortRef.current.signal.aborted) return
    const controller = new AbortController()
    abortRef.current = controller
    setLastRun({ action, prompt: promptText })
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
      if (controller.signal.aborted) return
      if (final.status === 'unavailable') {
        setError(
          final.reason === 'noKey'
            ? msg('Connect a model in Ask AI Setup first to use Inline Copilot.')
            : final.reason === 'notAllowed'
              ? msg('Your account does not have the ai.use capability.')
              : msg('Please sign in to use Inline Copilot.'),
        )
      } else if (final.status === 'failed') {
        setError(final.error ?? msg('Inline AI request failed.'))
        notify.error(msg('Inline AI request failed. See Copilot for details.'))
      } else if (final.text && !acc) {
        setOutput(final.text)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : msg('Inline AI request failed.'))
        notify.error(msg('Inline AI request failed. See Copilot for details.'))
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setStreaming(false)
      }
    }
  }

  return (
    <>
      {!keysLoading && !hasSavedModel && (
        <Alert tone="info">
          <div className="fl-between">
            <span>{msg('Connect a model once in Folio AI Setup to power Ask AI, Inline Copilot, and plugins directly from your browser.')}</span>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onClose()
                openFloating({ page: 'settings' })
              }}
            >
              {msg('Connect model')}</Button>
          </div>
        </Alert>
      )}

      {selectedText && (
        <div className="fl-card" style={{ padding: 10, background: 'var(--fl-bg-subtle)' }}>
          <div className="fl-faint" style={{ fontSize: '0.74rem', marginBottom: 4 }}>{msg('Selected context')}</div>
          <div style={{ fontSize: '0.84rem', maxHeight: 80, overflowY: 'auto' }}>{selectedText}</div>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {QUICK_ACTIONS.map(item => (
          <Button
            key={item.id}
            size="sm"
            disabled={streaming}
            onClick={() => runAction(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <div className="fl-row">
        <input
          className="fl-input"
          placeholder={msg('Or describe what to write, rewrite, or translate…')}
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
            {msg('Stop')}</Button>
        ) : (
          <Button
            variant="primary"
            icon="sparkles"
            disabled={!customPrompt.trim()}
            onClick={() => runAction('custom', customPrompt.trim())}
          >
            {msg('Generate')}</Button>
        )}
      </div>

      {error && (
        <Alert tone="danger">
          <div className="fl-between">
            <span>{error}</span>
            {lastRun && (
              <Button size="sm" onClick={() => runAction(lastRun.action, lastRun.prompt)}>
                {msg('Retry')}</Button>
            )}
          </div>
        </Alert>
      )}

      {(streaming || output) && (
        <div className="fl-card" style={{ maxHeight: 320, overflowY: 'auto' }}>
          {streaming && !output ? (
            <span className="fl-shimmer">{msg('Generating response…')}</span>
          ) : (
            <MarkdownText content={output} />
          )}
        </div>
      )}

      {output && !streaming && (
        <div className="fl-btn-row">
          {lastRun && (
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => runAction(lastRun.action, lastRun.prompt)}>
              {msg('Regenerate')}</Button>
          )}
          <CopyButton value={output} />
          {canSuggest && (
            <Button
              variant="primary"
              icon="suggest"
              onClick={() => {
                if (onApply(output, 'suggest') !== false) {
                  notify.success(msg('Applied as tracked suggestion'))
                  onClose()
                }
              }}
            >
              {msg('Apply as tracked suggestion')}</Button>
          )}
          {canWrite && selectedText && (
            <Button
              onClick={() => {
                if (onApply(output, 'replace') !== false) {
                  notify.success(msg('Replaced selection'))
                  onClose()
                }
              }}
            >
              {msg('Replace selection')}</Button>
          )}
          {canWrite && (
            <Button
              onClick={() => {
                if (onApply(output, 'insert') !== false) {
                  notify.success(msg('Inserted into document'))
                  onClose()
                }
              }}
            >
              {msg('Insert below')}</Button>
          )}
        </div>
      )}
    </>
  )
}

export function InlineAICopilot(props: CopilotBodyProps & { open: boolean }) {
  const { open, onClose, ...rest } = props
  // Mounting the inner body only while open guarantees fresh output/error/prompt state on every open.
  return (
    <Modal open={open} onClose={onClose} title={msg('Inline AI writing copilot')} wide>
      {open && <InlineAICopilotBody onClose={onClose} {...rest} />}
    </Modal>
  )
}
