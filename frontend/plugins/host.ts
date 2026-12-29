/**
 * `@folio/host`: what plugins can use from Folio. Everything here is documented in docs/help/plugins/api.md;
 * a test keeps the two in step.
 */
import { useEffect, useRef, useState } from 'react'
import { DOCS_PATH, docContentPath, docPath, FAVORITES_PATH, type CreateDocumentRequest, type DocumentDetail, type DocumentTreeNode, type SidebarPin } from '#shared/documents.ts'
import type { DriveDocument, DriveResult, DriveView } from '#shared/drive.ts'
import type { Locale } from '#shared/locale.ts'
import { docPage, signInPage, spacePage } from '#shared/pages.ts'
import { searchPath, type SearchResults, type SearchType } from '#shared/search.ts'
import { SPACES_PATH, spaceTreePath, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { useAskHost } from '../assistant/askHostContext.ts'
import { getLocale, useLanguage } from '../i18n/messages.ts'
import { withBase } from '../lib/base.ts'
import { formatRelativeTime } from '../lib/utils.ts'
import { notify } from '../lib/notify.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { confirm } from '../ui/index.ts'
import { MarkdownText } from '../ui/MarkdownText.tsx'
import { getActiveDocument, useActiveDocument, useActiveMarkdown } from '../workspace/activeDocument.ts'
import { Topbar } from '../workspace/AppFrame.tsx'
import { useAppRoutes } from '../workspace/appRoutes.tsx'
import { PageView } from '../workspace/PageView.tsx'
import { documentChanged } from '../workspace/documentActions.ts'
import { openSearch } from '../workspace/searchOpener.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { useListHook } from './registry.ts'
import type { PluginContext } from './types.ts'

type Navigate = (to: string, options?: { replace?: boolean }) => void
let routerNavigate: Navigate | null = null

export function setPluginNavigate(fn: Navigate | null): void {
  routerNavigate = fn
}

/** Opens an app path such as `/docs/<id>` without reloading the page; `replace` takes the current entry's place. */
export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (routerNavigate) routerNavigate(to, options)
  else if (options.replace) window.location.replace(withBase(to))
  else window.location.assign(withBase(to))
}

/** App paths for links and `navigate()`. */
export const paths = {
  home: '/',
  doc: (id: string) => docPage(id),
  space: spacePage,
  plugins: '/plugins',
  /** Sign-in, coming back to `returnTo` afterwards. */
  signIn: signInPage,
}

/** Read and write workspace data as the signed-in user. Calls fail with ApiError like Folio's own. */
export const workspace = {
  spaces: async (): Promise<SpaceSummary[]> => (await api<{ spaces: SpaceSummary[] }>(SPACES_PATH)).spaces,
  tree: async (spaceId: string): Promise<DocumentTreeNode[]> => (await api<{ tree: DocumentTreeNode[] }>(spaceTreePath(spaceId))).tree,
  document: (id: string): Promise<DocumentDetail> => api<DocumentDetail>(docPath(id)),
  /** Pages you opened recently, your favorites, pages shared with you, or your trash, latest first. */
  documents: async (view: DriveView = 'recent', limit = 10): Promise<DriveDocument[]> =>
    (await api<DriveResult>(`${DOCS_PATH}?${new URLSearchParams({ view, sort: 'activity', limit: String(limit) })}`)).documents,
  search: (q: string, options: { type?: SearchType; spaceId?: string; limit?: number } = {}): Promise<SearchResults> =>
    api<SearchResults>(searchPath({ q, ...options })),
  /** Adds a page to your favorites or takes it out, as its star does, and refreshes Folio's lists. */
  setFavorite: async (page: { id: string; spaceId: string }, favorite: boolean): Promise<void> => {
    await api(`${FAVORITES_PATH}/doc/${page.id}`, { method: favorite ? 'PUT' : 'DELETE' })
    await documentChanged({ type: 'favorite', id: page.id, spaceId: page.spaceId, isFavorite: favorite })
  },
  /**
   * Replaces a page's Markdown, and its title if given, as a whole: people editing it live reload into the
   * new text. Pass the `yjsEpoch` of the page you read; if the page was replaced since then, this fails with
   * a `conflict` ApiError and changes nothing. Returns the page's new `yjsEpoch` and `updatedAt`, and
   * refreshes Folio's lists when the title changed.
   */
  savePage: async (id: string, { markdown, title, yjsEpoch }: { markdown: string; title?: string; yjsEpoch: number }): Promise<{ yjsEpoch: number; updatedAt: string }> => {
    const saved = await api<{ yjsEpoch: number; updatedAt: string }>(docContentPath(id), {
      method: 'PUT', body: { markdown, ...(title !== undefined && { title }), source: 'api', yjsEpoch },
    })
    if (title !== undefined) await documentChanged()
    return { yjsEpoch: saved.yjsEpoch, updatedAt: saved.updatedAt }
  },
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

/** The pages pinned to the sidebar, in its order, kept up to date; `undefined` until they have loaded. */
export function usePinnedPages(): readonly SidebarPin[] | undefined {
  return useWorkspace().pins
}

/** The interface language, re-rendering when the user changes it. */
export function useLocale(): Locale {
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
  usePinnedPages,
  Topbar,
  PageView,
  MarkdownText,
} as const
