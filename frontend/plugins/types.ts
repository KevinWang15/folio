import type { ReactNode } from 'react'
import type { CreateEditorOptions } from 'markora'
import type { DiscoveredHookFile, PluginHookName, PluginManifest } from '#shared/plugins.ts'
import type { SearchResults, SearchType } from '#shared/search.ts'
import type { AiStatus } from '../ai/host.ts'
import type { AiRun, AiRunOptions } from '../ai/run.ts'
import type { IconName } from '../ui/Icon.tsx'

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
}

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

export interface PluginHookMap {
  'boot.stockCss': HookMiddleware<StockCssDecision, StockCssDecision | Promise<StockCssDecision>>
  'boot.beforeMount': HookMiddleware<BootMountInfo, void | Promise<void>>
  'request.intercept': HookMiddleware<ApiRequest, Promise<Response>>
  'shell.layout': HookMiddleware<{ children: ReactNode }, ReactNode>
  'shell.sidebar': HookMiddleware<{ collapsed: boolean }, ReactNode>
  'shell.sidebarItems': HookMiddleware<SidebarNavItem[], SidebarNavItem[]>
  'shell.topbar': HookMiddleware<{ children: ReactNode }, ReactNode>
  'shell.topbarActions': HookMiddleware<RenderItem[], RenderItem[]>
  'shell.overlays': HookMiddleware<RenderItem[], RenderItem[]>
  'router.routes': HookMiddleware<RouteDefinition[], RouteDefinition[]>
  'search.dialog': HookMiddleware<SearchDialogProps, ReactNode>
  'search.results': HookMiddleware<SearchResultsHookInput, SearchResults | Promise<SearchResults>>
  'editor.configure': HookMiddleware<EditorConfigureInput, CreateEditorOptions>
  'editor.toolbarActions': HookMiddleware<RenderItem[], RenderItem[]>
  'doc.sidebarPanels': HookMiddleware<RenderItem[], RenderItem[]>
  'ask.systemPrompt': HookMiddleware<string, string>
  'notices.toast': HookMiddleware<{ message: string; tone?: 'info' | 'success' | 'warning' | 'error' }, void>
  'plugin.settings': HookMiddleware<PluginSettingsProps, ReactNode>
}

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
  entries: readonly PluginRuntimeEntry[]
}
