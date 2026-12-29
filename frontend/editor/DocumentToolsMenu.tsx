import { getLocale, msg } from '../i18n/messages.ts'
import { useCallback, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { CommentThreadView, DocumentDetail } from '#shared/documents.ts'
import { countWords, markdownText } from '#shared/markdown.ts'
import { formatDateTime, formatRelativeTime } from '../lib/utils.ts'
import { mayUseAi } from '#shared/session.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Avatar, Icon, Modal, type MenuEntry } from '../ui/index.ts'
import { DocumentMenuButton } from '../workspace/DocumentMenu.tsx'
import type { EditorMenuSections } from '../workspace/documentMenuContext.ts'
import { Presentation, PrintDocument, type DocumentSnapshot } from './DocumentOutput.tsx'
import type { FolioEditorHandle } from './FolioEditor.tsx'
import { TranslateDocument } from './TranslateDocument.tsx'
import { SaveVersionForm } from './VersionHistoryDrawer.tsx'
import { mentionedPeople } from './documentTools.ts'

type Tool =
  | { kind: 'present' | 'print' | 'translate' | 'info'; page: DocumentSnapshot }
  | { kind: 'people'; handles: string[] }
  | { kind: 'past' | 'version' }

interface EditorTools {
  ref: RefObject<FolioEditorHandle | null>
  hasText: boolean
  wide: boolean
  toggleWidth: () => void | Promise<void>
  replace: boolean
  canSave: boolean
  threads: CommentThreadView[] | null
  jump: (thread: CommentThreadView) => void
  history: () => void
  more: MenuEntry[]
}

export function DocumentToolsMenu({ doc, shareRef, allowExport, editor }: {
  doc: DocumentDetail
  shareRef?: string
  allowExport: boolean
  editor?: EditorTools
}) {
  const { session } = useSession()
  const [tool, setTool] = useState<Tool>()
  const close = useCallback(() => setTool(undefined), [])
  const snapshot = (kind: 'present' | 'print' | 'translate' | 'info') => () => {
    setTool({ kind, page: {
      title: doc.title, coverUrl: doc.coverUrl, shareRef,
      markdown: editor?.ref.current?.getMarkdown() ?? doc.markdown,
    } })
  }
  const canUseAi = mayUseAi(session) && !shareRef
  const sections: EditorMenuSections = { layout: [], output: [], details: [], more: [] }
  if (editor) {
    sections.layout.push({
      kind: 'submenu', id: 'width', label: msg('Page width'), icon: 'width',
      entries: [msg('Standard'), msg('Wide')].map((label, index) => {
        const checked = editor.wide === (index === 1)
        return { kind: 'item', id: label, label, checked, radio: true, actionKey: 'editor-width',
          onSelect: () => { if (!checked) return editor.toggleWidth() } }
      }),
    })
  }
  sections.layout.push({ kind: 'item', id: 'present', label: msg('Present'), icon: 'present', onSelect: snapshot('present') })
  if (editor) {
    sections.layout.push({ kind: 'item', id: 'find', label: editor.replace ? msg('Find and replace') : msg('Find in document'),
      icon: 'search', onSelect: () => editor.ref.current?.openFindBar(editor.replace) })
  }
  if (allowExport) {
    if (canUseAi) sections.output.push({ kind: 'item', id: 'translate', icon: 'translate', label: msg('Translate document'),
      disabled: editor ? !editor.hasText : !doc.markdown.trim(), onSelect: snapshot('translate') })
    sections.output.push({ kind: 'item', id: 'print', icon: 'print', label: msg('Print'), onSelect: snapshot('print') })
  }
  if (editor && session?.user && doc.capabilities.canWrite && doc.capabilities.canReview) {
    sections.details.push({ kind: 'item', id: 'save-version', icon: 'milestone', label: msg('Save as version'),
      onSelect: () => setTool({ kind: 'version' }) })
  }
  sections.details.push({ kind: 'item', id: 'info', icon: 'info', label: msg('Document info'), onSelect: snapshot('info') })
  if (editor && doc.capabilities.canReview) {
    sections.details.push(
      { kind: 'item', id: 'people', icon: 'at', label: msg('People mentioned'), disabled: !editor.threads,
        onSelect: () => setTool({ kind: 'people', handles: editor.ref.current?.mentionedHandles() ?? [] }) },
      { kind: 'item', id: 'history', label: msg('Version history'), icon: 'history', onSelect: editor.history },
      { kind: 'item', id: 'past', label: msg('Past comments'), icon: 'comment', disabled: !editor.threads,
        onSelect: () => setTool({ kind: 'past' }) },
    )
  }
  if (editor) {
    if (canUseAi) sections.more.push({ kind: 'item', id: 'ai-inline', label: msg('Inline AI copilot'), icon: 'sparkles',
      onSelect: () => editor.ref.current?.openInlineAi() })
    sections.more.push(...editor.more)
  }

  return <>
    <DocumentMenuButton doc={doc} label={msg('More options')} editorEntries={sections} allowExport={allowExport} shareRef={shareRef} />
    {tool?.kind === 'present' && <Presentation page={tool.page} close={close} />}
    {tool?.kind === 'print' && <PrintDocument page={tool.page} close={close} />}
    {tool && createPortal(<>
      {tool.kind === 'translate' && <TranslateDocument page={tool.page} close={close} />}
      {tool.kind === 'version' && editor && <Modal open title={msg('Save as version')} onClose={close}>
        <SaveVersionForm documentId={doc.id} canSave={editor.canSave} shareRef={shareRef} onSaved={close} />
      </Modal>}
      {tool.kind === 'info' && <Modal open title={msg('Document info')} onClose={close}>
        <DocumentInfo doc={doc} page={tool.page} />
      </Modal>}
      {tool.kind === 'people' && editor && <Modal open title={msg('People mentioned')} onClose={close}>
        <PeopleMentioned handles={tool.handles} threads={editor.threads ?? []} />
      </Modal>}
      {tool.kind === 'past' && editor && <Modal open title={msg('Past comments')} onClose={close}>
        <PastComments threads={editor.threads ?? []} jump={thread => { close(); editor.jump(thread) }} />
      </Modal>}
    </>, document.body)}
  </>
}

function DocumentInfo({ doc, page }: { doc: DocumentDetail; page: DocumentSnapshot }) {
  const words = countWords(page.markdown)
  const rows = [
    [msg('Owner'), doc.ownerName],
    [msg('Created'), formatDateTime(doc.createdAt)],
    [msg('Last edited'), formatDateTime(doc.updatedAt) + (doc.updatedByName ? ' · ' + doc.updatedByName : '')],
    [msg('Words'), words.toLocaleString(getLocale())],
    [msg('Characters'), Array.from(markdownText(page.markdown)).length.toLocaleString(getLocale())],
  ]
  if (!page.shareRef) rows.unshift([msg('Location'), [doc.spaceName, ...doc.breadcrumbs.map(b => b.title)].join(' / ')])
  return <div className="fl-stack">
    <h3 className="fl-document-info__title"><Icon name="file" />{page.title}</h3>
    <dl className="fl-document-info">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </div>
}

function PeopleMentioned({ handles, threads }: { handles: string[]; threads: CommentThreadView[] }) {
  const people = mentionedPeople(handles, threads)
  if (!people.length) return <p className="fl-muted">{msg('No one is mentioned in this document or its discussions.')}</p>
  return <ul className="fl-document-results">
    {people.map(({ handle, body, messages }) => <li key={handle}>
      <Avatar name={handle} soft size={32} />
      <div>
        <strong>@{handle}</strong>
        <span>{[body && msg('{body} in document', { body }), messages && msg('{messages} in comments', { messages })].filter(Boolean).join(' · ')}</span>
      </div>
    </li>)}
  </ul>
}

function PastComments({ threads, jump }: { threads: CommentThreadView[]; jump: EditorTools['jump'] }) {
  const past = threads.filter(thread => thread.status === 'resolved').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  if (!past.length) return <p className="fl-muted">{msg('Resolved inline and document comments will appear here.')}</p>
  return <div className="fl-document-results">
    {past.map(thread => <button type="button" key={thread.id} onClick={() => jump(thread)}>
      <Avatar name={thread.createdByName} soft size={32} />
      <div>
        <strong>{thread.createdByName}</strong>
        <span>{thread.target === 'passage' ? msg('Inline') : msg('Document')} · {formatRelativeTime(thread.updatedAt)}</span>
        <p>{markdownText(thread.messages[0]?.body ?? thread.quoteText)}</p>
      </div>
      <Icon name="chevronRight" />
    </button>)}
  </div>
}
