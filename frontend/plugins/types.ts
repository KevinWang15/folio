import type { ReactNode } from 'react'
import type { CreateEditorOptions } from 'markora'
import type { DiscoveredHookFile, PluginHookName, PluginManifest } from '#shared/plugins.ts'
import type { SearchResults, SearchType } from '#shared/search.ts'
import type { AiStatus } from '../ai/host.ts'
import type { AiRun, AiRunOptions } from '../ai/run.ts'
import type { IconName } from '../ui/Icon.tsx'
import type { ActiveDocument } from '../workspace/activeDocument.ts'

export type Dispose = () => void

export type HookMiddleware<TInput, TResult = TInput> = (
  input: TInput,
  next: (input: TInput) => TResult,
  ctx: PluginContext,
) => TResult

export interface StockCssDecision {
  app: boolean
  fonts: boolean
  markdown: boolean
}

export interface BootMountInfo {
  stockCss: StockCssDecision
}

export interface ApiRequest {
  path: string
  init: RequestInit
}

export interface SidebarNavItem {
  id: string
  to: string
  label: string
  group: 'main' | 'admin' | 'footer'
  icon: IconName
}

export interface RenderItem {
  id: string
  render: () => ReactNode
}

export interface RouteDefinition {
  path: string
  element: ReactNode
  /** Only for signed-in people: everyone else is sent to sign in, then back. */
  signedIn?: boolean
  /**
   * Whether the page sits in Folio's frame (sidebar, dialogs, plugin layouts), which stays mounted as you
   * move between such pages. Defaults to true; sign-in and shared links set false and draw the whole screen.
   */
  frame?: boolean
}

/** Input to every list hook: the entries so far plus the hook's context. Return the new array. */
export type ListInput<T, C = object> = C & { items: T[] }

export interface SearchDialogProps {
  open: boolean
  onClose: () => void
}

export interface SearchResultsHookInput {
  query: string
  type?: SearchType
  results: SearchResults
}

export interface EditorConfigureInput {
  documentId: string
  options: CreateEditorOptions
}

export interface PluginSettingsProps {
  onClose: () => void
}

/** What the stock app frame is made of, for plugins that replace `shell.layout`. */
export interface ShellLayoutProps {
  /** The stock frame: sidebar, page area and dialogs. Render it to keep Folio's layout. */
  children: ReactNode
  /** Folio's page area, holding the current page. */
  main: ReactNode
  /** The current page, with its top bar. */
  page: ReactNode
  sidebar: ReactNode
  /** Search, dialogs, plugin overlays and import progress. A replacement layout must render these too. */
  dialogs: ReactNode
  /** Says so while an administrator views Folio as someone else. A replacement layout must render it too. */
  banner: ReactNode
  pathname: string
}

export interface ShellSidebarProps {
  collapsed: boolean
}

export interface ShellTopbarProps {
  /** The stock topbar contents: menu button, page title, page actions and app actions. */
  children: ReactNode
  title: ReactNode
  actions: ReactNode
}

type List<T, C = object> = HookMiddleware<ListInput<T, C>, T[]>

export interface PluginHookMap {
  'boot.stockCss': HookMiddleware<StockCssDecision, StockCssDecision | Promise<StockCssDecision>>
  'boot.beforeMount': HookMiddleware<BootMountInfo, void | Promise<void>>
  'request.intercept': HookMiddleware<ApiRequest, Promise<Response>>
  'shell.layout': HookMiddleware<ShellLayoutProps, ReactNode>
  'shell.sidebar': HookMiddleware<ShellSidebarProps, ReactNode>
  'shell.sidebarItems': List<SidebarNavItem>
  'shell.topbar': HookMiddleware<ShellTopbarProps, ReactNode>
  'shell.topbarActions': List<RenderItem, { pathname: string }>
  'shell.overlays': List<RenderItem, { pathname: string }>
  'router.routes': List<RouteDefinition>
  'search.dialog': HookMiddleware<SearchDialogProps, ReactNode>
  'search.results': HookMiddleware<SearchResultsHookInput, SearchResults | Promise<SearchResults>>
  'editor.configure': HookMiddleware<EditorConfigureInput, CreateEditorOptions>
  'editor.toolbarActions': List<EditorAction, { document: ActiveDocument }>
  'doc.sidebarPanels': List<SidebarPanel, { document: ActiveDocument }>
  'ask.systemPrompt': HookMiddleware<string, string>
  'notices.toast': HookMiddleware<{ message: string; tone?: 'info' | 'success' | 'warning' | 'error' }, void>
  'plugin.settings': HookMiddleware<PluginSettingsProps, ReactNode>
}

/** An entry in the editor's More formatting menu, under Plugins. */
export interface EditorAction {
  id: string
  label: string
  icon?: IconName
  run: (document: ActiveDocument) => void
}

/** A panel in the document's side rail. It gets a button in the document header. */
export interface SidebarPanel extends RenderItem {
  title: string
  icon: IconName
}

export type { ListHookName } from '#shared/plugins.ts'

export interface PluginContext {
  readonly plugin: {
    readonly id: string
    readonly version: string
  }
  readonly assets: {
    has(path: string): boolean
    url(path: string): string
    json<T = unknown>(path: string): Promise<T>
  }
  readonly storage: {
    get<T = unknown>(key: string): Promise<T | undefined>
    set(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<void>
    clear(): Promise<void>
    /** Calls `listener` with the new value whenever this plugin stores `key`. Returns a function that stops it. */
    watch<T = unknown>(key: string, listener: (value: T | undefined) => void): Dispose
  }
  readonly events: {
    on(event: string, listener: (payload: unknown) => void): Dispose
    emit(event: string, payload?: unknown): void
  }
  readonly ai: {
    status(): Promise<AiStatus>
    run(options: AiRunOptions): Promise<AiRun>
  }
  readonly log: {
    debug(...args: unknown[]): void
    info(...args: unknown[]): void
    warn(...args: unknown[]): void
    error(...args: unknown[]): void
  }
}

export type PluginStatus = 'active' | 'disabled' | 'incompatible' | 'conflict' | 'error' | 'safeMode'

export interface PluginRuntimeEntry {
  id: string
  manifest: PluginManifest
  hookFiles: DiscoveredHookFile[]
  hasBootHooks: boolean
  enabled: boolean
  order: number
  sizeBytes: number
  iconUrl?: string
  /** Problems that don't stop the plugin, such as entries Folio had to drop. */
  warnings: string[]
  status: PluginStatus
  error?: string
  conflicts?: Array<{ hook: PluginHookName; ownerId: string; ownerName: string }>
  registeredHooks: PluginHookName[]
}

export interface PluginHostSnapshot {
  safeMode: boolean
  needsReload: boolean
  stockCss: StockCssDecision
  booted: boolean
  /** Whether `entries` has been read from this browser's installed plugins yet. */
  listed: boolean
  entries: readonly PluginRuntimeEntry[]
}
