import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, type DragEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { DOCS_PATH, type DocumentTreeNode } from '#shared/documents.ts'
import { docPage } from '#shared/pages.ts'
import type { SpaceSummary } from '#shared/spaces.ts'
import { api, errorMessage } from '../api.ts'
import { useFileDrop } from '../components/useFileDrop.tsx'
import { readPageFile } from '../lib/fileDrop.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { documentChanged } from './documentActions.ts'

export function usePageImport() {
  const { session } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const userId = session?.user?.id
  const drop = useFileDrop('import', userId ?? '', 'import-pages')
  const active = useRef<string | null>(null)
  const context = `${location.key}:${userId}`
  useEffect(() => {
    active.current = context
    return () => { active.current = null }
  }, [context])

  const importPages = async (files: File[], spaceId: string, parentId?: string) => {
    // Read the entire approved selection before creating the first page.
    const pages = await Promise.all(files.map(readPageFile))
    const created: string[] = []
    try {
      for (const page of pages) {
        if (active.current !== context) break
        const result = await api<{ id: string }>(DOCS_PATH, {
          method: 'POST', body: { spaceId, parentId, ...page },
        })
        created.push(result.id)
      }
    } catch (error) {
      const message = errorMessage(error, msg('Import failed'))
      const failure = msg('Could not import “{name}”. {message}', { name: files[created.length].name, message })
      const progress = created.length ? msg('Imported {completed} of {total} pages.', { completed: created.length, total: pages.length }) : ''
      throw new Error([failure, progress].filter(Boolean).join(' '), { cause: error })
    } finally {
      if (created.length) await documentChanged({ type: 'created', id: created[0], spaceId })
    }
    if (created.length !== pages.length) {
      notify.warning(msg('Import stopped after {completed} of {total} pages.', { completed: created.length, total: pages.length }))
      return
    }
    notify.success(pages.length === 1 ? msg('Imported “{title}”', { title: pages[0].title }) : msg('Imported {length} pages', { length: pages.length }))
    if (active.current === context) navigate(docPage(created[0]))
  }

  return {
    ui: drop.ui,
    busy: drop.busy,
    pick: (file: File, spaceId: string) => drop.run(() => importPages([file], spaceId)),
    bind: (space?: SpaceSummary, parent?: DocumentTreeNode) => {
      const enabled = !!userId && !!space && (parent ? parent.capabilities.canCreateChild : space.canCreateDoc)
      return {
        ...drop.dragProps(enabled),
        onDropCapture: (event: DragEvent<HTMLElement>) => drop.receive(event, enabled ? () => ({
          label: [...space.orgPath, space.name, parent?.title].filter(Boolean).join(' / '),
          accept: files => importPages(files, space.id, parent?.id),
        }) : null),
      }
    },
  }
}
