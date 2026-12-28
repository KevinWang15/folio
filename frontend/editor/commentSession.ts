import { msg } from '../i18n/messages.ts'
import type { MarkdownEditor } from 'markora'
import { encodeYjsRange, pickCollabColor, resolveYjsRange, type Y } from 'markora/collab'
import {
  buildDocTextIndex, extractCommentQuote, resolveOverlapPolicy, reanchorQuoteInDoc, sanitizeHighlightColor,
  type CommentPanelMutation, type CommentsPanelOptions, type CommentThread,
} from 'markora/comments'
import { docCommentsPath, type CommentThreadView } from '#shared/documents.ts'
import { api, ApiError } from '../api.ts'
import { confirm } from '../ui/index.ts'
import { notify } from '../lib/notify.ts'

export type DiscussionAction = Exclude<CommentPanelMutation, { type: 'createThread' | 'setColor' }>
  | { type: 'createDiscussion'; body: string }

/** Only explicit user intents are writes. Neither remote changes nor re-anchoring can write comments. */
export function createCommentSession(
  editor: MarkdownEditor, comments: CommentsPanelOptions['comments'], doc: Y.Doc,
  documentId: string, epoch: number, onThreads: (threads: CommentThreadView[]) => void, shareRef?: string,
) {
  const path = docCommentsPath(documentId)
  const { state, commands } = editor.extensions.get(comments)
  const threads = new Map<string, CommentThreadView>()
  const messages = new Map<string, CommentThreadView['messages'][number]>()
  const controller = new AbortController()
  const { signal } = controller
  let retry: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  let broadcast: ReturnType<typeof setTimeout> | undefined
  let invalidated = false
  let failed = false
  let activate: string | undefined

  function apply(rows: CommentThreadView[]) {
    threads.clear()
    messages.clear()
    // Only passage threads participate in text anchoring, overlap and highlight controls.
    const passages = rows.filter(t => t.target === 'passage')
    const pmDoc = editor.view.state.doc
    const index = passages.length ? buildDocTextIndex(pmDoc) : undefined
    commands.replaceThreads(passages.map((t): CommentThread => {
      threads.set(t.id, t)
      const a = t.anchor
      const quote = { text: t.quoteText, textBefore: a?.textBefore ?? '', textAfter: a?.textAfter ?? '' }
      // A restore starts a new Yjs coordinate system. Portable quotes survive that boundary.
      const relative = a?.range && a.epoch === epoch && resolveYjsRange(doc, editor, a.range)
      const range = relative || reanchorQuoteInDoc(pmDoc, quote, { index, offsetHint: a?.offsetHint })
      return {
        id: t.id, quote, offsetHint: a?.offsetHint,
        from: range?.from ?? 0, to: range?.to ?? 0, orphaned: !range,
        color: sanitizeHighlightColor(t.color), status: t.status,
        createdAt: Date.parse(t.createdAt), updatedAt: Date.parse(t.updatedAt),
        comments: t.messages.map(m => {
          messages.set(m.id, m)
          return {
            id: m.id,
            author: {
              id: m.authorId ?? undefined, name: m.authorName,
              color: m.authorColor ?? pickCollabColor(m.authorId ?? m.authorName),
            },
            body: m.body, createdAt: Date.parse(m.createdAt),
            ...(m.updatedAt !== m.createdAt && { updatedAt: Date.parse(m.updatedAt) }),
          }
        }),
      }
    }))
    if (activate && threads.has(activate)) commands.setActiveThread(activate)
    activate = undefined
    onThreads(rows)
  }

  // Coalesce bursts. Never let an older GET overwrite a newer committed action.
  function refresh() {
    if (signal.aborted) return
    clearTimeout(retry)
    clearTimeout(broadcast)
    broadcast = undefined
    invalidated = true
    if (pending) return pending
    pending = (async () => {
      while (invalidated && !signal.aborted) {
        invalidated = false
        try {
          const res = await api<{ threads: CommentThreadView[] }>(path, { shareRef, signal })
          if (!invalidated && !signal.aborted) apply(res.threads)
          failed = false
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
            apply([])
            notify.error(error.message)
            return
          }
          if (!failed) notify.error(msg('Could not refresh comments. Retrying…'))
          failed = true
          retry = setTimeout(refresh, 5000)
          return
        }
      }
    })().finally(() => { pending = undefined })
    return pending
  }

  async function submit(action: CommentPanelMutation | DiscussionAction) {
    if (signal.aborted) return false
    if (action.type === 'createDiscussion') {
      await api(path, { method: 'POST', shareRef, body: { body: action.body } })
    } else if (action.type === 'createThread') {
      const { selection, body, color } = action
      const pmDoc = editor.view.state.doc
      const match = selection.to <= pmDoc.content.size
        ? extractCommentQuote(pmDoc, selection.from, selection.to) : null
      const range = match?.quote.text === selection.quote.text
        ? selection : reanchorQuoteInDoc(pmDoc, selection.quote)
      if (!range) throw new Error(msg('The selected text changed. Select the passage again.'))
      const policy = state.getOverlappingPolicy()
      const resolved = resolveOverlapPolicy(state.getThreads(), range.from, range.to, policy)
      if (!resolved.accepted) throw new Error(msg('This passage already has a highlight. Allow overlap or choose another passage.'))
      const affected = resolved.deletedThreads.map(({ id }) => {
        const thread = threads.get(id)
        if (!thread?.canDelete) throw new Error(msg('You cannot remove an overlapping thread. Choose “Allow overlapping” to keep both.'))
        return { id, updatedAt: thread.updatedAt }
      })
      const anchor = extractCommentQuote(pmDoc, resolved.from, resolved.to)
      if (!anchor) throw new Error(msg('Select a passage to comment on it.'))
      const { text, textBefore, textAfter } = anchor.quote
      const endpoints = encodeYjsRange(doc, editor, resolved) ?? undefined
      const merge = policy === 'merge'
      if (affected.length) {
        const accepted = await confirm({
          title: merge ? msg('Merge overlapping discussions?') : msg('Replace overlapping discussions?'),
          message: merge ? msg('Move all messages to this new thread?') : msg('Permanently delete all overlapping threads and their replies?'),
          confirmLabel: merge ? msg('Merge') : msg('Replace'), tone: 'danger',
        })
        if (!accepted || signal.aborted) return false
      }
      const created = await api<CommentThreadView>(path, {
        method: 'POST', shareRef, body: {
          body, color, quoteText: text,
          anchor: { textBefore, textAfter, offsetHint: anchor.offsetHint, epoch, range: endpoints },
          overlap: affected.length ? { mode: merge ? 'merge' : 'replace', threads: affected } : undefined,
        },
      })
      activate = created.id
    } else {
      const thread = path + '/' + encodeURIComponent(action.threadId)
      switch (action.type) {
        case 'reply':
          await api(thread + '/replies', { method: 'POST', shareRef, body: { body: action.body } })
          break
        case 'setColor':
        case 'setStatus':
          await api(thread, {
            method: 'PATCH', shareRef, body: action.type === 'setColor' ? { color: action.color } : { status: action.status },
          })
          break
        case 'deleteThread':
          if (!await confirm({
            title: msg('Delete thread?'), message: msg('Permanently delete this discussion and all its replies?'),
            confirmLabel: msg('Delete'), tone: 'danger',
          }) || signal.aborted) return false
          await api(thread, { method: 'DELETE', shareRef })
          break
        case 'editMessage':
        case 'deleteMessage':
          await api(thread + '/messages/' + encodeURIComponent(action.messageId), {
            shareRef,
            method: action.type === 'editMessage' ? 'PATCH' : 'DELETE',
            body: action.type === 'editMessage' ? { body: action.body } : undefined,
          })
      }
    }
    // A committed post succeeded even if the subsequent read needs a retry.
    await refresh()
    return true
  }

  const panel = {
    canDeleteThread: t => threads.get(t.id)?.canDelete === true,
    canChangeThreadColor: t => threads.get(t.id)?.canChangeColor === true,
    canEditMessage: m => messages.get(m.id)?.canEdit === true,
    canDeleteMessage: m => messages.get(m.id)?.canDelete === true,
    onMutation: submit,
    onMutationError(error) {
      notify.error(error instanceof Error ? error.message : msg('Could not save your comment.'))
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) void refresh()
    },
  } satisfies Partial<CommentsPanelOptions>

  return {
    panel, refresh,
    async post(action: DiscussionAction) {
      try {
        return await submit(action)
      } catch (error) {
        panel.onMutationError(error)
        return false
      }
    },
    changed() {
      // The initiating browser also gets the broadcast, often just before its HTTP response.
      broadcast ??= setTimeout(() => {
        broadcast = undefined
        void refresh()
      }, 80)
    },
    destroy() {
      clearTimeout(broadcast)
      clearTimeout(retry)
      controller.abort()
    },
  }
}
