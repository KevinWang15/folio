/**
 * `@folio/host`: what plugins can use from Folio. Everything here is documented in docs/help/plugins/api.md;
 * a test keeps the two in step.
 */
import { useEffect, useRef, useState } from 'react'
import { DOCS_PATH, docPath, SIDEBAR_PINS_PATH, type CreateDocumentRequest, type DocumentDetail, type DocumentTreeNode, type SidebarPin } from '#shared/documents.ts'
import type { DriveDocument, DriveResult } from '#shared/drive.ts'
import { searchPath, type SearchResults, type SearchType } from '#shared/search.ts'
import { SPACES_PATH, spaceTreePath, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { getLocale, useLanguage } from '../i18n/messages.ts'
import { withBase } from '../lib/base.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { notify } from '../lib/notify.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { RequireAuth } from '../session/RequireAuth.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { confirm } from '../ui/index.ts'
import { MarkdownText } from '../ui/MarkdownText.tsx'
import { getActiveDocument, useActiveDocument, useActiveMarkdown } from '../workspace/activeDocument.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useAppRoutes } from '../workspace/appRoutes.tsx'
import { PageView } from '../workspace/PageView.tsx'
import { documentChanged } from '../workspace/documentActions.ts'
import { openSearch } from '../workspace/searchOpener.ts'
import { useListHook } from './registry.ts'
import type { PluginContext } from './types.ts'

let routerNavigate: ((to: string) => void) | null = null

export function setPluginNavigate(fn: ((to: string) => void) | null): void {
  routerNavigate = fn
}

/** Opens an app path such as `/docs/<id>` without reloading the page. */
export function navigate(to: string): void {
  if (routerNavigate) routerNavigate(to)
  else window.location.assign(withBase(to))
}

/** App paths for links and `navigate()`. */
export const paths = {
  home: '/',
  doc: (id: string) => `/docs/${id}`,
  space: (id: string) => `/spaces/${id}`,
  plugins: '/plugins',
}

/** Read and write workspace data as the signed-in user. Calls fail with ApiError like Folio's own. */
export const workspace = {
  spaces: async (): Promise<SpaceSummary[]> => (await api<{ spaces: SpaceSummary[] }>(SPACES_PATH)).spaces,
  tree: async (spaceId: string): Promise<DocumentTreeNode[]> => (await api<{ tree: DocumentTreeNode[] }>(spaceTreePath(spaceId))).tree,
  document: (id: string): Promise<DocumentDetail> => api<DocumentDetail>(docPath(id)),
  recent: async (limit = 10): Promise<DriveDocument[]> =>
    (await api<DriveResult>(`${DOCS_PATH}?${new URLSearchParams({ view: 'recent', sort: 'activity', limit: String(limit) })}`)).documents,
  search: (q: string, options: { type?: SearchType; spaceId?: string; limit?: number } = {}): Promise<SearchResults> =>
    api<SearchResults>(searchPath({ q, ...options })),
  /** The pages pinned to the sidebar, in the sidebar's order. */
  pins: async (): Promise<SidebarPin[]> => (await api<{ pins: SidebarPin[] }>(SIDEBAR_PINS_PATH)).pins,
  /** Creates a page and refreshes the sidebar. Returns the new page. */
  createPage: async (request: CreateDocumentRequest): Promise<DocumentDetail> => {
    const created = await api<DocumentDetail>(DOCS_PATH, { method: 'POST', body: request })
    await documentChanged({ type: 'created', id: created.id, spaceId: created.spaceId })
    return created
  },
}

/**
 * A value this plugin keeps in `ctx.storage`, as React state. Every component using the same key sees changes
 * at once. Returns `[value, setValue, loaded]`.
 */
export function usePluginStorage<T>(ctx: PluginContext, key: string, fallback: T): [T, (value: T) => Promise<void>, boolean] {
  const fallbackRef = useRef(fallback)
  const [state, setState] = useState<{ value: T; loaded: boolean }>({ value: fallback, loaded: false })
  useEffect(() => {
    let alive = true
    const off = ctx.storage.watch<T>(key, value => setState({ value: value ?? fallbackRef.current, loaded: true }))
    void ctx.storage.get<T>(key).then(value => {
      if (alive) setState({ value: value ?? fallbackRef.current, loaded: true })
    })
    return () => { alive = false; off() }
  }, [ctx, key])
  return [state.value, value => ctx.storage.set(key, value), state.loaded]
}

/** The interface language, re-rendering when the user changes it. */
export function useLocale(): string {
  useLanguage()
  return getLocale()
}

export const hostModule = {
  navigate,
  paths,
  workspace,
  openSearch,
  notify,
  confirm,
  useSession,
  useAskHost,
  useTheme: () => useSession().settings.theme,
  useLocale,
  getLocale,
  formatRelativeTime,
  useActiveDocument,
  useActiveMarkdown,
  getActiveDocument,
  usePluginStorage,
  useListHook,
  usePageTitle,
  useAppRoutes,
  AppFrame,
  PageView,
  RequireAuth,
  MarkdownText,
} as const
