import type { PageTools } from './config.ts'

type ActivityKind = 'read' | 'calculate' | 'file' | 'edit'
const ORDER: ActivityKind[] = ['read', 'calculate', 'file', 'edit']
const DOING: Record<ActivityKind, string> = {
  read: 'Reading workspace',
  calculate: 'Calculating',
  file: 'Saving files',
  edit: 'Editing document',
}
const DONE: Record<ActivityKind, string> = {
  read: 'read workspace',
  calculate: 'calculated',
  file: 'saved files',
  edit: 'made changes',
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
  capitalized(parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)

export type CallState = 'running' | 'done' | 'failed' | 'stopped'

export function callState({ result, isError }: { result?: unknown; isError?: boolean }, running: boolean): CallState {
  if (result === undefined) return running ? 'running' : 'stopped'
  return isError || (result as { ok?: unknown } | null)?.ok === false ? 'failed' : 'done'
}

export function activitySummary(calls: readonly { kind: ActivityKind; state: CallState }[]): { label: string; count: string } {
  const count = calls.length === 1 ? '1 step' : `${calls.length} steps`
  const running = calls.find(call => call.state === 'running')
  if (running) return { label: DOING[running.kind], count }
  const done = ORDER.filter(kind => calls.some(call => call.kind === kind && call.state === 'done')).map(kind => DONE[kind])
  const notes = [
    calls.some(call => call.state === 'failed') && 'some steps failed',
    calls.some(call => call.state === 'stopped') && 'some steps did not finish',
  ].filter((note): note is string => Boolean(note))
  return {
    label: done.length ? [sentence(done), ...notes].join('; ') : capitalized(notes.join('; ')),
    count,
  }
}

const BUILT_IN_TOOL_LABELS: Readonly<Record<string, string>> = {
  workspace__list_files: 'List files',
  workspace__read_file: 'Read a file',
  workspace__write_file: 'Write a file',
  workspace__delete_file: 'Delete a file',
  workspace__save_tool_result: 'Save to a file',
  workspace__run_javascript: 'Calculate (JS)',
  page__read_element: 'Read from page',
}

export function toolLabel(toolName: string, tools: PageTools = {}): string {
  return tools[toolName]?.label ?? BUILT_IN_TOOL_LABELS[toolName] ?? capitalized(toolName.split('__').at(-1)!.replaceAll('_', ' '))
}
