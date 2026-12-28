import { msg } from '../i18n/messages.ts'
import type { PageTools } from './config.ts'

type ActivityKind = 'read' | 'calculate' | 'file' | 'edit'
const ORDER: ActivityKind[] = ['read', 'calculate', 'file', 'edit']
const DOING: Record<ActivityKind, string> = {
  get read() { return msg('Reading workspace') },
  get calculate() { return msg('Calculating') },
  get file() { return msg('Saving files') },
  get edit() { return msg('Editing document') },
}
const DONE: Record<ActivityKind, string> = {
  get read() { return msg('read workspace') },
  get calculate() { return msg('calculated') },
  get file() { return msg('saved files') },
  get edit() { return msg('made changes') },
}

export function activityOf(toolName: string, tools: PageTools = {}): ActivityKind {
  if (toolName.startsWith('workspace__')) {
    const name = toolName.slice('workspace__'.length)
    if (name === 'run_javascript') return 'calculate'
    if (name === 'save_tool_result') return 'read'
    return 'file'
  }
  return tools[toolName]?.edits ? 'edit' : 'read'
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const sentence = (parts: string[]) =>
  capitalized(parts.length < 2 ? parts.join('') : msg('{value} and {value2}', { value: parts.slice(0, -1).join(', '), value2: parts.at(-1)! }))

export type CallState = 'running' | 'done' | 'failed' | 'stopped'

export function callState({ result, isError }: { result?: unknown; isError?: boolean }, running: boolean): CallState {
  if (result === undefined) return running ? 'running' : 'stopped'
  return isError || (result as { ok?: unknown } | null)?.ok === false ? 'failed' : 'done'
}

export function activitySummary(calls: readonly { kind: ActivityKind; state: CallState }[]): { label: string; count: string } {
  const count = calls.length === 1 ? msg('1 step') : msg('{length} steps', { length: calls.length })
  const running = calls.find(call => call.state === 'running')
  if (running) return { label: DOING[running.kind], count }
  const done = ORDER.filter(kind => calls.some(call => call.kind === kind && call.state === 'done')).map(kind => DONE[kind])
  const notes = [
    calls.some(call => call.state === 'failed') && msg('some steps failed'),
    calls.some(call => call.state === 'stopped') && msg('some steps did not finish'),
  ].filter((note): note is string => Boolean(note))
  return {
    label: done.length ? [sentence(done), ...notes].join('; ') : capitalized(notes.join('; ')),
    count,
  }
}

const BUILT_IN_TOOL_LABELS: Readonly<Record<string, string>> = {
  get workspace__list_files() { return msg('List files') },
  get workspace__read_file() { return msg('Read a file') },
  get workspace__write_file() { return msg('Write a file') },
  get workspace__delete_file() { return msg('Delete a file') },
  get workspace__save_tool_result() { return msg('Save to a file') },
  get workspace__run_javascript() { return msg('Calculate (JS)') },
  get page__read_element() { return msg('Read from page') },
}

export function toolLabel(toolName: string, tools: PageTools = {}): string {
  return tools[toolName]?.label ?? BUILT_IN_TOOL_LABELS[toolName] ?? capitalized(toolName.split('__').at(-1)!.replaceAll('_', ' '))
}
