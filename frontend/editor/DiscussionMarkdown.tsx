import { msg } from '../i18n/messages.ts'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { MarkdownEditor } from 'markora'
import type { CommentMarkdownOptions } from 'markora/comments'
import { attachMentionAutocomplete, createMentionsExtension, type MentionProvider } from 'markora/mentions'
import { createDefaultSlashCommands } from 'markora/slash'
import { Button, IconButton } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { useEditorUploads } from './useEditorUploads.tsx'

export interface DiscussionEditors {
  markdown: CommentMarkdownOptions
  mentions?: MentionProvider
  fields: WeakMap<Node, MarkdownEditor>
  canUpload: boolean
}

function settings({ markdown, mentions }: DiscussionEditors, editable: boolean) {
  const config = markdown.configure?.({ editable })
  const people = createMentionsExtension({ items: mentions ?? [], enabled: editable && !!mentions })
  return { ...config, editable, extensions: [...(config?.extensions ?? []), people] }
}

/** Keep full Markdown readers out of the initial document load for long discussions. */
export function DiscussionBody({ body, editors }: { body: string; editors: DiscussionEditors }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = host.current!
    let disposed = false
    let reader: MarkdownEditor | undefined
    const observer = new IntersectionObserver(entries => {
      if (disposed || reader || !entries.some(entry => entry.isIntersecting) || !element.isConnected) return
      observer.disconnect()
      reader = editors.markdown.createEditor({
        ...settings(editors, false), element, markdown: body, history: false,
        attributes: { role: 'document', tabindex: '-1' },
      })
    }, { rootMargin: '240px' })
    observer.observe(element)
    return () => { disposed = true; observer.disconnect(); reader?.destroy() }
  }, [body, editors])
  return <div className="mdw-comment-markdown-body" ref={host} />
}

const linkCommand = createDefaultSlashCommands().find(command => command.id === 'link')

export function DiscussionComposer({ editors, initial = '', locked = false, label, submitLabel, save, close, actionKey }: {
  editors: DiscussionEditors
  initial?: string
  label: string
  submitLabel: string
  save: (body: string) => Promise<boolean>
  close: () => void
  actionKey?: string
  locked?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const source = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const editorRef = useRef<MarkdownEditor | null>(null)
  const [body, setBody] = useState(initial)
  const draft = useEffectEvent(() => body)
  const [raw, setRaw] = useState(false)
  const { watchUploads, hasUploads, uploadStatus } = useEditorUploads(editorRef)
  const { busy, run } = usePendingAction(actionKey)
  const limit = editors.markdown.maxLength
  const tooLong = limit !== undefined && body.length > limit

  useEffect(() => {
    const element = host.current!
    const editor = editors.markdown.createEditor({
      ...settings(editors, true), element, markdown: draft(),
      initialSelection: 'end',
    })
    editorRef.current = editor
    editors.fields.set(element, editor)
    const unwatch = watchUploads(editor)
    const unsubscribe = editor.subscribe('update', () => setBody(editor.getMarkdown()))
    editor.focus('end')
    element.closest('.fl-discussion__compose')?.scrollIntoView({ block: 'nearest' })
    return () => {
      unwatch()
      unsubscribe()
      editors.fields.delete(element)
      editorRef.current = null
      editor.destroy()
    }
  }, [editors, watchUploads])

  // Updating a translated hint must preserve the draft, selection and undo stack.
  useEffect(() => {
    editorRef.current?.updateOptions({ ariaLabel: label, placeholder: label })
  }, [editors, label])

  useEffect(() => {
    if (!raw || !source.current) return
    const area = source.current
    area.focus()
    area.setSelectionRange(area.value.length, area.value.length)
    const menu = editors.mentions && attachMentionAutocomplete(area, { items: editors.mentions })
    return () => menu?.destroy()
  }, [editors, raw])

  const submit = () => run(async () => {
    const editor = editorRef.current
    if (locked || !editor || editor.assets.getUploads().length) return
    const value = raw ? body : editor.getMarkdown()
    if (!value.trim() || (limit !== undefined && value.length > limit)) return
    if (await save(value)) close()
  })
  const execute = (action: (editor: MarkdownEditor) => void) => {
    const editor = editorRef.current
    if (editor) { editor.focus(); action(editor) }
  }

  return (
    <div className="fl-discussion__compose" aria-busy={busy}
      onKeyDownCapture={event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          void submit()
        }
      }}>
      <div className="mdw-comment-markdown" inert={busy}>
        <div className="mdw-comment-markdown__canvas" ref={host} hidden={raw} />
        {raw && <textarea className="mdw-comment-markdown__source" ref={source} rows={4}
          aria-label={msg('{label} Markdown source', { label })} value={body} onChange={event => setBody(event.target.value)} />}
        <div className="fl-discussion__tools" role="group" aria-label={msg('Comment formatting')}
          onMouseDown={event => { if (event.target instanceof Element && event.target.closest('button')) event.preventDefault() }}>
          {!raw && <>
            <IconButton size="sm" icon="bold" label={msg('Bold')} onClick={() => execute(e => e.commands.toggleMark('strong'))} />
            <IconButton size="sm" icon="italic" label={msg('Italic')} onClick={() => execute(e => e.commands.toggleMark('em'))} />
            {editors.mentions && <IconButton size="sm" icon="at" label={msg('Mention someone')} onClick={() => execute(e => {
              const { $from } = e.view.state.selection
              const before = $from.parent.textBetween(0, $from.parentOffset)
              e.commands.pastePlainText(before && !/\s$/.test(before) ? ' @' : '@')
            })} />}
            {linkCommand && <IconButton size="sm" icon="link" label={msg('Insert link')} onClick={() => execute(editor => {
              const { view } = editor
              void linkCommand.run({ editor, view, range: view.state.selection, query: '', deleteTrigger() {} })
            })} />}
            <IconButton size="sm" icon="table" label={msg('Insert table')}
              onClick={() => execute(e => e.commands.insertTable({ rows: 3, columns: 2 }))} />
            {editors.canUpload && <>
              <input type="file" ref={picker} multiple hidden onChange={event => {
                const input = event.currentTarget
                if (input.files?.length) editorRef.current?.assets.upload(input.files)
                input.value = ''
              }} />
              <IconButton size="sm" icon="paperclip" label={msg('Attach files or images')} onClick={() => picker.current?.click()} />
            </>}
          </>}
          <IconButton size="sm" label={msg('Markdown source')} icon="code" aria-pressed={raw} disabled={hasUploads}
            onClick={() => {
              const editor = editorRef.current
              if (!editor) return
              if (raw) {
                editor.commands.reconcileMarkdown(body, { emitChange: false })
                requestAnimationFrame(() => { if (!editor.isDestroyed) editor.focus('end') })
              } else setBody(editor.getMarkdown())
              setRaw(!raw)
            }} />
        </div>
      </div>
      {uploadStatus}
      {locked && <span role="status">{msg('This discussion was resolved. Reopen it to post your draft.')}</span>}
      {tooLong && <span role="alert">{msg('Comment exceeds {limit} characters.', { limit: limit! })}</span>}
      <div className="fl-row">
        <Button variant="ghost" size="sm" onClick={close} disabled={busy}>{msg('Cancel')}</Button>
        <Button variant="primary" size="sm" busy={busy} disabled={locked || !body.trim() || tooLong || hasUploads}
          title={submitLabel + ' (Ctrl/⌘ + Enter)'} onClick={submit}>{submitLabel}</Button>
      </div>
    </div>
  )
}
