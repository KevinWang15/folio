import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState } from 'react'
import { TEMPLATES_PATH, type DocumentTemplateView } from '#shared/documents.ts'
import type { SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Badge, Button, FloatingMenu, IconButton, Modal } from '../ui/index.ts'
import { useCreatePage } from './documentCommands.ts'
import { newPageKey } from './documentActions.ts'
import type { usePageImport } from './usePageImport.ts'

/** Split button that creates a page in `space`: blank, from a template, or by importing Markdown. */
export function NewPageButton({ space, importing }: { space?: SpaceSummary; importing: ReturnType<typeof usePageImport> }) {
  const { session, canGlobal } = useSession()
  const { create } = useCreatePage()
  const [templates, setTemplates] = useState<DocumentTemplateView[]>([])
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null)
  const [picking, setPicking] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const userId = session?.user?.id ?? null
  const canReadTemplates = canGlobal('template.read')

  useEffect(() => {
    if (!userId || !canReadTemplates) return
    const abort = new AbortController()
    void api<{ templates: DocumentTemplateView[] }>(TEMPLATES_PATH, { signal: abort.signal })
      .then(res => { if (!abort.signal.aborted) setTemplates(res.templates) })
      .catch(() => undefined)
    return () => abort.abort()
  }, [userId, canReadTemplates])

  if (!userId) return null
  const spaceId = space?.canCreateDoc ? space.id : undefined

  return (
    <div className="fl-split">
      <Button size="sm" variant="primary" icon="plus" aria-label={msg('New page')} title={msg('New page')} disabled={!spaceId}
        actionKey={spaceId && newPageKey(spaceId)} onClick={() => spaceId && create({ spaceId })}>
        <span className="fl-new-page__label">{msg('New page')}</span>
      </Button>
      <IconButton size="sm" variant="primary" icon="chevronDown" label={msg('More ways to create')} busy={importing.busy} disabled={!spaceId}
        aria-haspopup="menu" aria-expanded={!!menu} onClick={event => setMenu(menu ? null : event.currentTarget)} />
      <FloatingMenu anchor={menu && { element: menu, placement: 'bottom-end' }} onClose={() => setMenu(null)} entries={[
        ...(templates.length ? [{ kind: 'item' as const, id: 'template', icon: 'template' as const, label: msg('Start from a template…'), onSelect: () => setPicking(true) }] : []),
        { kind: 'item', id: 'import', icon: 'upload', label: msg('Import Markdown…'), onSelect: () => fileRef.current?.click() },
      ]} />
      <input ref={fileRef} type="file" accept=".md,.markdown,.txt" hidden onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file && spaceId) importing.pick(file, spaceId)
      }} />

      <Modal open={picking} onClose={() => setPicking(false)} title={msg('Start from a template')} wide>
        {space && <p className="fl-muted fl-small">{msg('The new page goes in {space}.', { space: space.name })}</p>}
        <div className="fl-templates">
          {templates.map(tpl => (
            <ActionButton key={tpl.id} type="button" disabled={!spaceId} actionKey={`template:${spaceId}:${tpl.id}`}
              className="fl-card fl-card--interactive fl-template-card" onClick={() => spaceId && create({ spaceId, templateId: tpl.id })}>
              <Badge>{tpl.category}</Badge>
              <strong className="fl-template-card__title">{tpl.title}</strong>
              <span className="fl-muted fl-small">{tpl.description}</span>
            </ActionButton>
          ))}
        </div>
      </Modal>
    </div>
  )
}
