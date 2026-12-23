import { Component, createElement, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  listHookKey,
  PLUGIN_SAFE_MODE_PARAM,
  PLUGINS_ACTIVE_STORAGE_KEY,
  type PluginHookName,
} from '#shared/plugins.ts'
import type {
  Dispose,
  PluginContext,
  PluginHostSnapshot,
  PluginHookMap,
  PluginRuntimeEntry,
  StockCssDecision,
} from './types.ts'

interface RegisteredHook<K extends PluginHookName = PluginHookName> {
  id: number
  pluginId: string
  order: number
  replaces: boolean
  handler: PluginHookMap[K]
  ctx: PluginContext
}

const DEFAULT_STOCK_CSS: StockCssDecision = { app: true, fonts: true, markdown: true }
const hooksByName = new Map<PluginHookName, RegisteredHook[]>()
const pluginErrors = new Map<string, string>()
const listeners = new Set<() => void>()
const eventListeners = new Map<string, Set<(payload: unknown) => void>>()

let nextHookId = 1
let registryVersion = 0
let stockCssDecision: StockCssDecision = { ...DEFAULT_STOCK_CSS }
let safeModeActive = false
let needsReloadFlag = false
let bootedFlag = false
let runtimeEntries: PluginRuntimeEntry[] = []
let snapshotCache: PluginHostSnapshot = {
  safeMode: false,
  needsReload: false,
  stockCss: stockCssDecision,
  booted: false,
  entries: runtimeEntries,
}

function notifyRegistry(): void {
  registryVersion += 1
  snapshotCache = {
    safeMode: safeModeActive,
    needsReload: needsReloadFlag,
    stockCss: stockCssDecision,
    booted: bootedFlag,
    entries: runtimeEntries,
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): Dispose {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function usePluginRegistryVersion(): number {
  return useSyncExternalStore(subscribe, () => registryVersion, () => registryVersion)
}

export function getPluginHostSnapshot(): PluginHostSnapshot {
  return snapshotCache
}

export function usePluginHostSnapshot(): PluginHostSnapshot {
  return useSyncExternalStore(subscribe, getPluginHostSnapshot, getPluginHostSnapshot)
}

export function isSafeModeUrl(search: string = typeof window !== 'undefined' ? window.location.search : ''): boolean {
  try {
    const params = new URLSearchParams(search)
    const safe = params.get(PLUGIN_SAFE_MODE_PARAM)
    if (safe === '1' || safe === 'true') return true
    const plugins = params.get('plugins')
    if (plugins === '0' || plugins === 'off' || plugins === 'false') return true
  } catch { /* ignore */ }
  return false
}

export function hasActivePluginsFlag(): boolean {
  try {
    return localStorage.getItem(PLUGINS_ACTIVE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function setStockCssDecision(next: StockCssDecision): void {
  stockCssDecision = { ...next }
  notifyRegistry()
}

export function setPluginHostMeta(patch: {
  safeMode?: boolean
  needsReload?: boolean
  booted?: boolean
  entries?: PluginRuntimeEntry[]
}): void {
  if (patch.safeMode !== undefined) safeModeActive = patch.safeMode
  if (patch.needsReload !== undefined) needsReloadFlag = patch.needsReload
  if (patch.booted !== undefined) bootedFlag = patch.booted
  if (patch.entries !== undefined) runtimeEntries = [...patch.entries]
  notifyRegistry()
}

export function getPluginError(pluginId: string): string | undefined {
  return pluginErrors.get(pluginId)
}

export function clearPluginError(pluginId: string): void {
  pluginErrors.delete(pluginId)
}

export function clearAllPluginErrors(): void {
  pluginErrors.clear()
}

export function recordPluginError(pluginId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  pluginErrors.set(pluginId, message)
  console.error(`[Folio Plugin: ${pluginId}]`, error)
  runtimeEntries = runtimeEntries.map(entry =>
    entry.id === pluginId
      ? { ...entry, status: entry.status === 'incompatible' ? 'incompatible' : 'error', error: message }
      : entry,
  )
  notifyRegistry()
}

export function hasHooks(name: PluginHookName): boolean {
  const list = hooksByName.get(name)
  return list !== undefined && list.length > 0
}

export function hasScopedHook(pluginId: string, name: PluginHookName): boolean {
  const list = hooksByName.get(name)
  return Boolean(list?.some(entry => entry.pluginId === pluginId))
}

export function registerPluginHook<K extends PluginHookName>(
  pluginId: string,
  order: number,
  name: K,
  handler: PluginHookMap[K],
  ctx: PluginContext,
  replaces = false,
): Dispose {
  const entry: RegisteredHook<K> = { id: nextHookId++, pluginId, order, replaces, handler, ctx }
  const list = hooksByName.get(name) ?? []
  list.push(entry)
  list.sort((a, b) => Number(a.replaces) - Number(b.replaces) || a.order - b.order || a.id - b.id)
  hooksByName.set(name, list)
  notifyRegistry()

  return () => {
    const current = hooksByName.get(name)
    if (!current) return
    const idx = current.findIndex(item => item.id === entry.id)
    if (idx >= 0) {
      current.splice(idx, 1)
      if (current.length === 0) hooksByName.delete(name)
      notifyRegistry()
    }
  }
}

export function getRegisteredHooksForPlugin(pluginId: string): PluginHookName[] {
  const names: PluginHookName[] = []
  for (const [name, list] of hooksByName.entries()) {
    if (list.some(item => item.pluginId === pluginId)) names.push(name)
  }
  return names
}

function dedupeListResult<T>(name: PluginHookName, result: T): T {
  const keyField = listHookKey(name)
  if (!keyField || !Array.isArray(result)) return result
  const seen = new Set<unknown>()
  const deduped: unknown[] = []
  for (const item of result) {
    if (item && typeof item === 'object' && keyField in item) {
      const keyVal = (item as Record<string, unknown>)[keyField]
      if (seen.has(keyVal)) {
        console.warn(`[Folio Plugin] Duplicate list item key "${String(keyVal)}" dropped for hook "${name}".`)
        continue
      }
      seen.add(keyVal)
    }
    deduped.push(item)
  }
  return deduped as T
}

export function runHook<
  K extends PluginHookName,
  TInput = Parameters<PluginHookMap[K]>[0],
  TResult = ReturnType<PluginHookMap[K]>,
>(name: K, input: TInput, base: (input: TInput) => TResult): TResult {
  const list = hooksByName.get(name)
  if (!list || list.length === 0) return base(input)
  const chain = [...list]
  const dispatch = (index: number, current: TInput): TResult => {
    if (index >= chain.length) return base(current)
    const entry = chain[index]!
    let nextCalled = false
    const next = (nextInput: TInput) => {
      nextCalled = true
      return dispatch(index + 1, nextInput)
    }
    try {
      const fn = entry.handler as unknown as (arg: TInput, nextFn: (a: TInput) => TResult, ctx: PluginContext) => TResult
      return fn(current, next, entry.ctx)
    } catch (error) {
      if (nextCalled) throw error
      recordPluginError(entry.pluginId, error)
      return dispatch(index + 1, current)
    }
  }
  return dedupeListResult(name, dispatch(0, input))
}

export async function runAsyncHook<
  K extends PluginHookName,
  TInput = Parameters<PluginHookMap[K]>[0],
  TResult = Awaited<ReturnType<PluginHookMap[K]>>,
>(name: K, input: TInput, base: (input: TInput) => TResult | Promise<TResult>): Promise<TResult> {
  const list = hooksByName.get(name)
  if (!list || list.length === 0) return base(input)
  const chain = [...list]
  const dispatch = async (index: number, current: TInput): Promise<TResult> => {
    if (index >= chain.length) return base(current)
    const entry = chain[index]!
    let nextCalled = false
    const next = (nextInput: TInput) => {
      nextCalled = true
      return dispatch(index + 1, nextInput)
    }
    try {
      const fn = entry.handler as unknown as (arg: TInput, nextFn: (a: TInput) => Promise<TResult>, ctx: PluginContext) => TResult | Promise<TResult>
      return await fn(current, next, entry.ctx)
    } catch (error) {
      if (nextCalled) throw error
      recordPluginError(entry.pluginId, error)
      return dispatch(index + 1, current)
    }
  }
  return dedupeListResult(name, await dispatch(0, input))
}

class PluginRenderBoundary extends Component<
  { pluginId: string; fallback: () => ReactNode; children?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { recordPluginError(this.props.pluginId, error) }
  render() { return this.state.failed ? this.props.fallback() : this.props.children }
}

export function renderHook<K extends PluginHookName, TProps = Parameters<PluginHookMap[K]>[0]>(
  name: K,
  props: TProps,
  base: (props: TProps) => ReactNode,
): ReactNode {
  const list = hooksByName.get(name)
  if (!list || list.length === 0) return base(props)
  const chain = [...list]
  const dispatch = (index: number, currentProps: TProps): ReactNode => {
    if (index >= chain.length) return base(currentProps)
    const entry = chain[index]!
    let nextCalled = false
    const next = (nextProps: TProps) => {
      nextCalled = true
      return dispatch(index + 1, nextProps)
    }
    try {
      const fn = entry.handler as unknown as (arg: TProps, nextFn: (a: TProps) => ReactNode, ctx: PluginContext) => ReactNode
      return createElement(
        PluginRenderBoundary,
        { key: `pl:${entry.pluginId}:${entry.id}`, pluginId: entry.pluginId, fallback: () => dispatch(index + 1, currentProps) },
        fn(currentProps, next, entry.ctx),
      )
    } catch (error) {
      if (nextCalled) throw error
      recordPluginError(entry.pluginId, error)
      return dispatch(index + 1, currentProps)
    }
  }
  return dispatch(0, props)
}

export function renderScopedHook<K extends 'plugin.settings'>(
  pluginId: string,
  name: K,
  props: Parameters<PluginHookMap[K]>[0],
): ReactNode {
  const list = hooksByName.get(name)?.filter(entry => entry.pluginId === pluginId)
  if (!list || list.length === 0) return null
  const entry = list[0]!
  try {
    const fn = entry.handler as unknown as (
      arg: Parameters<PluginHookMap[K]>[0],
      nextFn: (a: Parameters<PluginHookMap[K]>[0]) => ReactNode,
      ctx: PluginContext,
    ) => ReactNode
    return createElement(
      PluginRenderBoundary,
      { key: `pl-scoped:${entry.pluginId}:${entry.id}`, pluginId: entry.pluginId, fallback: () => null },
      fn(props, () => null, entry.ctx),
    )
  } catch (error) {
    recordPluginError(entry.pluginId, error)
    return null
  }
}

export function useHookValue<K extends PluginHookName, TInput, TResult>(
  name: K,
  input: TInput,
  base: (input: TInput) => TResult,
): TResult {
  usePluginRegistryVersion()
  if (!hasHooks(name)) return base(input)
  return runHook(name, input, base)
}

/**
 * Toast helper routed through the `notices.toast` plugin hook so plugins can intercept or augment notifications.
 */
export function notifyToast(message: string, tone: 'info' | 'success' | 'error' = 'info'): void {
  runHook('notices.toast', { message, tone }, ({ message: msg, tone: t }) => {
    if (t === 'success') toast.success(msg)
    else if (t === 'error') toast.error(msg)
    else toast.info(msg)
  })
}

export function onPluginEvent(event: string, listener: (payload: unknown) => void): Dispose {
  const set = eventListeners.get(event) ?? new Set()
  set.add(listener)
  eventListeners.set(event, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) eventListeners.delete(event)
  }
}

export function emitPluginEvent(event: string, payload?: unknown): void {
  const set = eventListeners.get(event)
  if (!set) return
  for (const listener of [...set]) {
    try { listener(payload) } catch (err) { console.error(`[Folio Plugin] event "${event}" failed:`, err) }
  }
}
