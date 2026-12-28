import { msg } from '../i18n/messages.ts'
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { MarkdownEditor } from 'markora'
import type { CommentThreadView } from '#shared/documents.ts'
import { formatDateTime, formatRelativeTime } from '../lib/utils.ts'
import { Avatar, Badge, Button, confirm, Icon, IconButton, LoadingStatus } from '../ui/index.ts'
import type { DiscussionAction } from './commentSession.ts'
import { DiscussionBody, DiscussionComposer, type DiscussionEditors } from './DiscussionMarkdown.tsx'

export interface DocumentCommentsHandle {
  focus(thread?: CommentThreadView): void
  editorAt(target: Node): MarkdownEditor | undefined
}

interface DiscussionProps {
  editors: DiscussionEditors
  canComment: boolean
  post(action: DiscussionAction): Promise<boolean>
}

export function DocumentComments({ ref, threads, ...props }: DiscussionProps & {
  ref: Ref<DocumentCommentsHandle>
  threads?: CommentThreadView[]
}) {
  const section = useRef<HTMLElement>(null)
  const [showResolved, setShowResolved] = useState(false)
  const [composing, setComposing] = useState(false)
  const [focusRequest, setFocusRequest] = useState<{ threadId?: string }>()
  // Focus after React mounts a previously hidden resolved thread, even on a slow render.
  useLayoutEffect(() => {
    if (!focusRequest) return
    const { threadId } = focusRequest
    const element = threadId ? document.getElementById('discussion-' + threadId) : section.current
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: 'center' })
  }, [focusRequest])
  useImperativeHandle(ref, () => ({
    editorAt: target => props.editors.fields.get(target),
    focus(thread) {
      if (thread?.status === 'resolved') setShowResolved(true)
      setFocusRequest({ threadId: thread?.id })
    },
  }))
  if (!threads) return <LoadingStatus>{msg('Loading comments…')}</LoadingStatus>
  if (!threads.length && !props.canComment) return null
  const resolved = threads.filter(t => t.status === 'resolved').length
  const open = threads.length - resolved
  const prompt = msg('Leave a comment on this document…')
  return (
    <section ref={section} tabIndex={-1} className="fl-discussion" aria-label={msg('Document comments')}>
      <header className="fl-discussion__heading">
        <h2>{msg('Document comments')} <Badge>{open}</Badge></h2>
        {resolved > 0 && <Button size="sm" variant="ghost" icon="check" aria-pressed={showResolved}
          onClick={() => setShowResolved(value => !value)}>
          {showResolved ? msg('Hide resolved ({count})', { count: resolved }) : msg('Show resolved ({count})', { count: resolved })}
        </Button>}
      </header>
      {threads.map(thread =>
        <DiscussionThread key={thread.id} thread={thread} showResolved={showResolved} {...props} />)}
      {props.canComment && (composing
        ? <DiscussionComposer editors={props.editors} label={prompt} submitLabel={msg('Comment')}
            save={body => props.post({ type: 'createDiscussion', body })} close={() => setComposing(false)} />
        : <button type="button" className="fl-discussion__prompt" onClick={() => setComposing(true)}>
            <Icon name="comment" size={16} />{prompt}
          </button>)}
    </section>
  )
}

function DiscussionThread({ thread, showResolved, canComment, editors, post }: DiscussionProps & {
  thread: CommentThreadView
  showResolved: boolean
}) {
  const [replying, setReplying] = useState(false)
  const [editId, setEditing] = useState<string>()
  const resolved = thread.status === 'resolved'
  const actionKey = 'comment-thread:' + thread.id
  const editing = thread.messages.find(message => message.id === editId)
  const drafting = canComment && (replying || !!editing)
  // Another participant can resolve a thread while a draft is open.
  if (resolved && !showResolved && !drafting) return null

  return (
    <article id={'discussion-' + thread.id} tabIndex={-1} className="fl-discussion__thread">
      {thread.messages.map((message, index) => {
        const first = index === 0
        const author = message.authorName
        return (
          <div className="fl-discussion__message" key={message.id}>
            <Avatar name={author} size={first ? 30 : 26} soft />
            <div className="fl-discussion__byline">
              <strong>{author}</strong>
              <time dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>
                {formatRelativeTime(message.createdAt)}
              </time>
              {message.updatedAt !== message.createdAt && <span title={formatDateTime(message.updatedAt)}>{msg('Edited')}</span>}
              {first && resolved && <Badge tone="success">{msg('Resolved')}</Badge>}
            </div>
            <div className="fl-discussion__actions">
              {message.canEdit && !drafting &&
                <IconButton size="sm" label={first ? msg('Edit comment') : msg('Edit reply')} icon="edit" actionKey={actionKey}
                  onClick={() => setEditing(message.id)} />}
              {first && canComment && (!drafting || resolved) &&
                <IconButton size="sm" label={resolved ? msg('Reopen discussion') : msg('Resolve discussion')}
                  icon={resolved ? 'undo' : 'check'} actionKey={actionKey}
                  onClick={async () => { await post({ type: 'setStatus', threadId: thread.id, status: resolved ? 'open' : 'resolved' }) }} />}
              {first && thread.canDelete && !drafting &&
                <IconButton size="sm" label={msg('Delete discussion')} icon="trash" actionKey={actionKey}
                  onClick={async () => { await post({ type: 'deleteThread', threadId: thread.id }) }} />}
              {!first && message.canDelete && !drafting &&
                <IconButton size="sm" label={msg('Delete reply')} icon="trash" actionKey={actionKey}
                  onClick={async () => {
                    if (await confirm({ title: msg('Delete reply?'), message: msg('Permanently delete this reply?'), confirmLabel: msg('Delete'), tone: 'danger' })) {
                      await post({ type: 'deleteMessage', threadId: thread.id, messageId: message.id })
                    }
                  }} />}
            </div>
            <div className="fl-discussion__body">
              {editing === message && canComment && (message.canEdit || resolved)
                ? <DiscussionComposer editors={editors} label={first ? msg('Edit comment') : msg('Edit reply')} initial={message.body} locked={resolved}
                    actionKey={actionKey} submitLabel={msg('Save')} close={() => setEditing(undefined)}
                    save={body => post({ type: 'editMessage', threadId: thread.id, messageId: message.id, body })} />
                : <DiscussionBody body={message.body} editors={editors} />}
            </div>
          </div>
        )
      })}
      {canComment && !editing && (!resolved || replying) && (
        replying ? <DiscussionComposer editors={editors} actionKey={actionKey} label={msg('Write a reply…')} submitLabel={msg('Reply')} locked={resolved}
          save={body => post({ type: 'reply', threadId: thread.id, body })} close={() => setReplying(false)} />
          : <Button size="sm" variant="ghost" className="fl-discussion__reply" actionKey={actionKey}
              onClick={() => setReplying(true)}>{msg('Reply')}</Button>
      )}
    </article>
  )
}
