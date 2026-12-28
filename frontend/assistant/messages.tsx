import { msg } from '../i18n/messages.ts'
import { ComposerPrimitive, groupPartByType, MessagePrimitive, ThreadPrimitive, useAuiState, type ToolCallMessagePartProps } from '@assistant-ui/react'
import {
  AskAIAddFromPage,
  AskAIAddImage,
  AskAIBranchPicker,
  AskAIComposerElements,
  AskAIComposerImages,
  AskAICopy,
  AskAIEdit,
  AskAIMessageActions,
  AskAIMessageContent,
  AskAIMessageElements,
  AskAIMessageError,
  AskAIMessageImages,
  AskAINextVersion,
  AskAIPreviousVersion,
  AskAIRegenerate,
  AskAIVersionCount,
  useAskAI,
} from '@kevinwang15/byok-ai'
import { Icon, type IconName } from '../ui/index.ts'
import { activityOf, activitySummary, callState, toolLabel, type CallState } from './activity.ts'
import { AnswerMarkdown } from './AnswerMarkdown.tsx'
import { useAssistant } from './config.ts'
import illustration from './folio-ai.svg'

function argsSummary(args: Record<string, unknown> | undefined): string {
  if (!args) return ''
  return Object.values(args)
    .flatMap(value =>
      typeof value === 'string' && value.length <= 44
        ? [value]
        : Array.isArray(value) && value.every(item => typeof item === 'string')
          ? [value.join(', ')]
          : [],
    )
    .slice(0, 3)
    .join(' · ')
}

function resultText(result: unknown): string {
  if (typeof result === 'string') return result
  const content = (result as { content?: { type: string; text?: string }[] } | undefined)?.content
  const text = Array.isArray(content) ? content.map(part => part.text ?? '').join('\n') : undefined
  if (text === undefined) return JSON.stringify(result, null, 2)
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

const STATES: Record<CallState, { label: string; icon: IconName | null }> = {
  running: { get label() { return msg('Running') }, icon: null },
  done: { get label() { return msg('Done') }, icon: 'check' },
  failed: { get label() { return msg('Failed') }, icon: 'alert' },
  stopped: { get label() { return msg('Stopped') }, icon: 'stop' },
}

function PatchPreview({ patch }: { patch: string }) {
  const lines = patch.split('\n')
  return (
    <div className="fl-diff" style={{ maxHeight: 220 }}>
      {lines.map((line, i) => {
        const kind = line.startsWith('+') && !line.startsWith('+++')
          ? 'added'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'removed'
            : 'same'
        const sigil = kind === 'added' ? '+' : kind === 'removed' ? '-' : ' '
        const text = kind === 'same' ? line : line.slice(1)
        return (
          <div key={i} className={`fl-diff__line${kind !== 'same' ? ` fl-diff__line--${kind}` : ''}`}>
            <span className="fl-diff__ln">{i + 1}</span>
            <span className="fl-diff__ln" />
            <span className="fl-diff__sigil">{sigil}</span>
            <span>{text}</span>
          </div>
        )
      })}
    </div>
  )
}

function ToolCall({ toolName, args, argsText, result, isError, status }: ToolCallMessagePartProps) {
  const { config } = useAssistant()
  const { label, icon } = STATES[callState({ result, isError }, status.type === 'running')]
  const parsedArgs = args as Record<string, unknown> | undefined
  const summary = argsSummary(parsedArgs)
  const patchArg = (toolName === 'edit_body' || toolName === 'suggest_body_edit') && typeof parsedArgs?.patch === 'string'
    ? parsedArgs.patch
    : null
  return (
    <details className="fl-ai-tool">
      <summary className="fl-ai-tool-row">
        {icon ? <Icon name={icon} size={14} /> : <span className="fl-spinner" aria-hidden="true" />}
        <span className="fl-ai-tool-name">{toolLabel(toolName, config.tools)}</span>
        {summary && <span className="fl-ai-tool-args">{summary}</span>}
        <span className="fl-ai-tool-state">{label}</span>
        <Icon name="chevronRight" size={14} className="fl-ai-chevron" />
      </summary>
      <div className="fl-ai-tool-detail">
        <span>{patchArg ? msg('Patch') : msg('Input')}</span>
        {patchArg ? <PatchPreview patch={patchArg} /> : <pre>{argsText || '{}'}</pre>}
        <span>{msg('Result')}</span>
        <pre>{result === undefined ? msg('No result yet.') : resultText(result)}</pre>
      </div>
    </details>
  )
}

const TOOL_GROUPS = groupPartByType({ 'tool-call': ['group-tools'] })

function ToolsSummary({ indices, active }: { indices: readonly number[]; active: boolean }) {
  const { config } = useAssistant()
  const calls = useAuiState(state =>
    indices
      .map(index => {
        const part = state.message.content[index] as { type: string; toolName?: string; result?: unknown; isError?: boolean } | undefined
        return part?.type === 'tool-call'
          ? `${part.toolName}:${callState(part, state.message.status?.type === 'running')}`
          : ''
      })
      .join('\n'),
  )
  const entries = calls
    .split('\n')
    .filter(Boolean)
    .map(call => {
      const at = call.lastIndexOf(':')
      return { kind: activityOf(call.slice(0, at), config.tools), state: call.slice(at + 1) as CallState }
    })
  const { label, count } = activitySummary(entries)
  return (
    <>
      {active ? (
        <span className="fl-spinner" aria-hidden="true" />
      ) : (
        <Icon name={entries.every(entry => entry.state === 'done') ? 'check' : 'alert'} size={14} />
      )}
      <span>{label}</span>
      <span className="fl-ai-tools-count">{count}</span>
    </>
  )
}

function AnswerText({ text }: { text: string }) {
  const isIntermediate = useAuiState(state => {
    const content: readonly { type: string; text?: string }[] = state.message.content
    let at = content.length - 1
    while (at >= 0 && !(content[at]!.type === 'text' && content[at]!.text === text)) at--
    return at >= 0 && content.slice(at + 1).some(part => part.type === 'tool-call')
  })
  return isIntermediate ? (
    <div className="fl-ai-step-note"><AnswerMarkdown /></div>
  ) : (
    <AnswerMarkdown />
  )
}

function Versions() {
  return (
    <AskAIBranchPicker className="fl-ai-versions">
      <AskAIPreviousVersion><Icon name="chevronLeft" size={14} /></AskAIPreviousVersion>
      <AskAIVersionCount />
      <AskAINextVersion><Icon name="chevronRight" size={14} /></AskAINextVersion>
    </AskAIBranchPicker>
  )
}

export function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="fl-ai-message is-assistant" data-byok="message" data-role="assistant">
      <MessagePrimitive.GroupedParts groupBy={TOOL_GROUPS}>
        {({ part, children }) => {
          switch (part.type) {
            case 'group-tools':
              return (
                <details className="fl-ai-tools">
                  <summary className="fl-ai-tools-summary">
                    <ToolsSummary indices={part.indices} active={part.counts.running > 0 || part.counts.requiresAction > 0} />
                    <Icon name="chevronRight" size={14} className="fl-ai-chevron" />
                  </summary>
                  <div className="fl-ai-tools-list">{children}</div>
                </details>
              )
            case 'text':
              return <AnswerText text={part.text} />
            case 'tool-call':
              return <ToolCall {...part} />
            case 'indicator':
              return (
                <div className="fl-ai-working" role="status">
                  <span className="fl-spinner" aria-hidden="true" />
                  <span>{msg('Thinking…')}</span>
                </div>
              )
            default:
              return null
          }
        }}
      </MessagePrimitive.GroupedParts>
      <AskAIMessageError className="fl-ai-error" />
      <div className="fl-ai-message-footer">
        <Versions />
        <AskAIMessageActions className="fl-ai-message-actions">
          <AskAICopy copied={<Icon name="check" size={14} />} title={msg('Copy answer')}>
            <Icon name="copy" size={14} />
          </AskAICopy>
          <AskAIRegenerate title={msg('Regenerate answer')}>
            <Icon name="undo" size={14} />
          </AskAIRegenerate>
        </AskAIMessageActions>
      </div>
    </MessagePrimitive.Root>
  )
}

export function UserMessage() {
  return (
    <MessagePrimitive.Root className="fl-ai-message is-user" data-byok="message" data-role="user">
      <AskAIMessageImages />
      <AskAIMessageElements />
      <div className="fl-ai-question">
        <div className="fl-ai-question-tools">
          <AskAIMessageActions className="fl-ai-message-actions">
            <AskAIEdit title={msg('Edit message')}>
              <Icon name="edit" size={14} />
            </AskAIEdit>
          </AskAIMessageActions>
          <Versions />
        </div>
        <div className="fl-ai-bubble">
          <AskAIMessageContent />
        </div>
      </div>
    </MessagePrimitive.Root>
  )
}

export function EditComposer() {
  return (
    <MessagePrimitive.Root className="fl-ai-message is-user" data-byok="message" data-role="user">
      <ComposerPrimitive.Root className="fl-ai-edit">
        <AskAIComposerElements />
        <AskAIComposerImages />
        <ComposerPrimitive.Input className="fl-ai-composer-input" aria-label={msg('Edit message')} autoFocus addAttachmentOnPaste={false} />
        <div className="fl-ai-edit-actions">
          <ComposerPrimitive.Cancel className="fl-btn fl-btn--sm">{msg('Cancel')}</ComposerPrimitive.Cancel>
          <ThreadPrimitive.If running={false}>
            <ComposerPrimitive.Send className="fl-btn fl-btn--sm fl-btn--primary">{msg('Send')}</ComposerPrimitive.Send>
          </ThreadPrimitive.If>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  )
}

export function EmptyChat() {
  const { copy } = useAssistant().config
  return (
    <div className="fl-ai-empty">
      <img src={illustration} alt="" width={144} height={78} className="fl-ai-illustration" />
      <h3>{copy.heading}</h3>
      <p>{copy.intro}</p>
      <div className="fl-ai-suggestions">
        {copy.suggestions.map(item => (
          <ThreadPrimitive.Suggestion
            key={item.label}
            prompt={item.prompt}
            method="replace"
            autoSend
            className="fl-ai-suggestion"
          >
            <Icon name={item.icon} size={17} />
            <span>{item.label}</span>
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    </div>
  )
}

export function Composer() {
  const { images } = useAskAI()
  const { config } = useAssistant()
  return (
    <ComposerPrimitive.Root className="fl-ai-composer">
      <AskAIComposerElements />
      <ComposerPrimitive.AttachmentDropzone className="fl-ai-composer-body" disabled={!images}>
        <AskAIComposerImages />
        <ComposerPrimitive.Input
          className="fl-ai-composer-input"
          placeholder={config.copy.placeholder}
          aria-label={msg('Message')}
          autoFocus
        />
      </ComposerPrimitive.AttachmentDropzone>
      <AskAIAddImage className="fl-btn fl-btn--icon fl-btn--ghost fl-btn--sm" aria-label={msg('Attach image')} title={msg('Attach image (or paste / drop)')}>
        <Icon name="image" size={15} />
      </AskAIAddImage>
      <AskAIAddFromPage className="fl-btn fl-btn--icon fl-btn--ghost fl-btn--sm" aria-label={msg('Add from page')} title={msg('Pick a part of the page to attach')}>
        <Icon name="select" size={15} />
      </AskAIAddFromPage>
      <ThreadPrimitive.If running={false}>
        <ComposerPrimitive.Send className="fl-ai-send" aria-label={msg('Send message')} title={msg('Send (Enter)')}>
          <Icon name="arrowUp" size={16} />
        </ComposerPrimitive.Send>
      </ThreadPrimitive.If>
      <ThreadPrimitive.If running>
        <ComposerPrimitive.Cancel className="fl-ai-send" aria-label={msg('Stop generating')} title={msg('Stop')}>
          <Icon name="stop" size={14} />
        </ComposerPrimitive.Cancel>
      </ThreadPrimitive.If>
    </ComposerPrimitive.Root>
  )
}
