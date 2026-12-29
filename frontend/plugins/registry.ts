import { Component, createElement, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  hookKind,
  listHookKey,
  PLUGIN_SAFE_MODE_PARAM,
  PLUGINS_ACTIVE_STORAGE_KEY,
  type PluginHookName,
} from '#shared/plugins.ts'
import type {
  Dispose,
  ListHookName,
  PluginContext,
  PluginHostSnapshot,
  PluginHookMap,
  PluginRuntimeEntry,
  StockCssDecision,
} from './types.ts'

type Input<K extends PluginHookName> = Parameters<PluginHookMap[K]>[0]
type Output<K extends PluginHookName> = ReturnType<PluginHookMap[K]>
type AnyHandler = (input: unknown, next: (input: unknown) => unknown, ctx: PluginContext) => unknown

interface RegisteredHook {
  id: number
  pluginId: string
  order: number
  replaces: boolean
  handler: AnyHandler
  ctx: PluginContext
}

/** Routes plugins can never change, so a broken plugin can always be removed. */
const PROTECTED_ROUTES = new Set(['/plugins', '/help/*'])

const hooksByName = new Map<PluginHookName, RegisteredHook[]>()
const pluginErrors = new Map<string, string>()
const pluginWarnings = new Map<string, Set<string>>()
const listeners = new Set<() => void>()
const eventListeners = new Map<string, Set<(payload: unknown) => void>>()

let nextHookId = 1
let registryVersion = 0
let stockCssDecision: StockCssDecision = { app: true, fonts: true, markdown: true }
let safeModeActive = false
let needsReloadFlag = false
let bootedFlag = false
let runtimeEntries: PluginRuntimeEntry[] = []
let entriesListed = false
let snapshotCache = buildSnapshot()

function buildSnapshot(): PluginHostSnapshot {
  return {
    safeMode: safeModeActive,
    needsReload: needsReloadFlag,
    stockCss: stockCssDecision,
    booted: bootedFlag,
    listed: entriesListed,
    entries: runtimeEntries.map(entry => ({
      ...entry,
      warnings: [...(pluginWarnings.get(entry.id) ?? [])],
    })),
  }
}

function notifyRegistry(): void {
  registryVersion += 1
  snapshotCache = buildSnapshot()
  for (const listener of listeners) listener()
}

let notifyScheduled = false
/** Hooks run during React renders; defer the store update so no component updates mid-render. */
function scheduleNotifyRegistry(): void {
  if (notifyScheduled) return
  notifyScheduled = true
  queueMicrotask(() => {
    notifyScheduled = false
    notifyRegistry()
  })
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
  if (patch.entries !== undefined) {
    runtimeEntries = [...patch.entries]
    entriesListed = true
  }
  notifyRegistry()
}

export function getPluginError(pluginId: string): string | undefined {
  return pluginErrors.get(pluginId)
}

/** Forget a plugin's error and warnings before it starts again. */
export function clearPluginProblems(pluginId: string): void {
  pluginErrors.delete(pluginId)
  pluginWarnings.delete(pluginId)
}

export function clearAllPluginProblems(): void {
  pluginErrors.clear()
  pluginWarnings.clear()
}

/** Marks the plugin failed: its hooks are skipped until it is restarted. */
export function recordPluginError(pluginId: string, error: unknown, options?: { deferNotify?: boolean }): void {
  const message = error instanceof Error ? error.message : String(error)
  if (pluginErrors.get(pluginId) === message) return
  pluginErrors.set(pluginId, message)
  console.error(`[Folio plugin ${pluginId}]`, error)
  runtimeEntries = runtimeEntries.map(entry =>
    entry.id === pluginId && entry.status !== 'incompatible' ? { ...entry, status: 'error', error: message } : entry,
  )
  if (options?.deferNotify) scheduleNotifyRegistry()
  else notifyRegistry()
}

function warn(pluginId: string, message: string): void {
  const set = pluginWarnings.get(pluginId) ?? new Set<string>()
  if (set.has(message)) return
  set.add(message)
  pluginWarnings.set(pluginId, set)
  console.warn(`[Folio plugin ${pluginId}] ${message}`)
  scheduleNotifyRegistry()
}

export function hasHooks(name: PluginHookName): boolean {
  return (hooksByName.get(name)?.length ?? 0) > 0
}

export function hasScopedHook(pluginId: string, name: PluginHookName): boolean {
  return Boolean(hooksByName.get(name)?.some(entry => entry.pluginId === pluginId))
}

export function registerPluginHook<K extends PluginHookName>(
  pluginId: string,
  order: number,
  name: K,
  handler: PluginHookMap[K],
  ctx: PluginContext,
  replaces = false,
): Dispose {
  const entry: RegisteredHook = { id: nextHookId++, pluginId, order, replaces, handler: handler as unknown as AnyHandler, ctx }
  const list = hooksByName.get(name) ?? []
  list.push(entry)
  // Plugins higher on /plugins run first (outermost); replacements run innermost, next to Folio's own value.
  list.sort((a, b) => Number(a.replaces) - Number(b.replaces) || a.order - b.order || a.id - b.id)
  hooksByName.set(name, list)
  notifyRegistry()

  return () => {
    const current = hooksByName.get(name)
    const idx = current?.findIndex(item => item.id === entry.id) ?? -1
    if (!current || idx < 0) return
    current.splice(idx, 1)
    if (current.length === 0) hooksByName.delete(name)
    notifyRegistry()
  }
}

export function getRegisteredHooksForPlugin(pluginId: string): PluginHookName[] {
  return [...hooksByName.entries()].filter(([, list]) => list.some(item => item.pluginId === pluginId)).map(([name]) => name)
}

function activeChain(name: PluginHookName): RegisteredHook[] {
  return (hooksByName.get(name) ?? []).filter(entry => !pluginErrors.has(entry.pluginId))
}

const NO_ERROR = Symbol('no error')

const SKIPPED_NEXT = (name: PluginHookName) =>
  `${name} returned without calling next(). Add "${name}" to "replaces" in manifest.json if replacing Folio's value is intended.`

/**
 * Runs a value hook's middleware chain synchronously. A plugin that throws is marked failed and skipped;
 * if it threw after calling next(), the value the rest of the chain produced is used.
 */
export function runHook<K extends Exclude<PluginHookName, ListHookName>>(
  name: K,
  input: Input<K>,
  base: (input: Input<K>) => Output<K>,
): Output<K> {
  const chain = activeChain(name)
  if (chain.length === 0) return base(input)
  const dispatch = (index: number, current: unknown): unknown => {
    if (index >= chain.length) return base(current as Input<K>)
    const entry = chain[index]!
    let called = false
    let downstream: unknown
    let downstreamError: unknown = NO_ERROR
    const next = (nextInput: unknown) => {
      called = true
      try {
        downstream = dispatch(index + 1, nextInput)
      } catch (error) {
        downstreamError = error
        throw error
      }
      return downstream
    }
    try {
      const result = entry.handler(current, next, entry.ctx)
      if (!called && !entry.replaces) warn(entry.pluginId, SKIPPED_NEXT(name))
      return result
    } catch (error) {
      // An error from further down the chain, passed on: not this plugin's fault.
      if (error === downstreamError) throw error
      recordPluginError(entry.pluginId, error, { deferNotify: true })
      return called ? downstream : dispatch(index + 1, current)
    }
  }
  return dispatch(0, input) as Output<K>
}

export async function runAsyncHook<K extends PluginHookName>(
  name: K,
  input: Input<K>,
  base: (input: Input<K>) => Awaited<Output<K>> | Promise<Awaited<Output<K>>>,
): Promise<Awaited<Output<K>>> {
  const chain = activeChain(name)
  if (chain.length === 0) return base(input)
  const dispatch = async (index: number, current: unknown): Promise<unknown> => {
    if (index >= chain.length) return base(current as Input<K>)
    const entry = chain[index]!
    let called = false
    let downstream: Promise<unknown> | undefined
    const next = (nextInput: unknown) => {
      called = true
      downstream = dispatch(index + 1, nextInput)
      return downstream
    }
    try {
      const result = await entry.handler(current, next, entry.ctx)
      if (!called && !entry.replaces && hookKind(name) === 'value') warn(entry.pluginId, SKIPPED_NEXT(name))
      return result
    } catch (error) {
      // A failed request or a later plugin's error, passed on: not this plugin's fault.
      if (downstream && error === await downstream.then(() => NO_ERROR, failure => failure)) throw error
      recordPluginError(entry.pluginId, error, { deferNotify: true })
      return called && downstream ? downstream : dispatch(index + 1, current)
    }
  }
  return await dispatch(0, input) as Awaited<Output<K>>
}

class PluginBoundary extends Component<
  { pluginId: string; fallback?: () => ReactNode; children?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { recordPluginError(this.props.pluginId, error, { deferNotify: true }) }
  render() { return this.state.failed ? this.props.fallback?.() ?? null : this.props.children }
}

/** Renders `children` so an error inside them marks `pluginId` failed instead of breaking the page. */
export function pluginBoundary(pluginId: string, children: ReactNode, fallback?: () => ReactNode, key?: string): ReactNode {
  return createElement(PluginBoundary, { pluginId, fallback, key }, children)
}

type ListItem<K extends ListHookName> = Output<K> extends readonly (infer T)[] ? T : never
type AnyListInput = { items: unknown[] }

/**
 * Runs a list hook. Each plugin receives `{ items, ...context }` with the items so far and returns the new array.
 *
 * Every entry is attributed to the plugin that added it. When two entries share a key, Folio's own entry
 * wins, then the entry from the plugin highest on /plugins. Entries that plugins add render inside their
 * plugin's error boundary. Protected routes always keep Folio's own element.
 */
export function runListHook<K extends ListHookName>(name: K, input: Input<K>): Output<K> {
  const stock = (input as unknown as AnyListInput).items as ListItem<K>[]
  const chain = activeChain(name)
  if (chain.length === 0) return stock as Output<K>
  const owners = new Map<object, RegisteredHook>()
  const claim = (items: unknown, known: ReadonlySet<unknown>, entry: RegisteredHook) => {
    if (!Array.isArray(items)) return
    for (const item of items) {
      if (typeof item === 'object' && item !== null && !known.has(item) && !owners.has(item)) owners.set(item, entry)
    }
  }
  const dispatch = (index: number, current: AnyListInput): unknown[] => {
    if (index >= chain.length) return current.items
    const entry = chain[index]!
    const known = new Set<unknown>(current.items)
    let called = false
    let downstream: unknown[] | undefined
    const next = (nextInput: AnyListInput) => {
      called = true
      claim(nextInput?.items, known, entry)
      downstream = dispatch(index + 1, nextInput)
      return downstream
    }
    try {
      const result = entry.handler(current, next as (input: unknown) => unknown, entry.ctx)
      if (!Array.isArray(result)) throw new Error(`${name} must return an array.`)
      claim(result, new Set([...known, ...(downstream ?? [])]), entry)
      if (!called && !entry.replaces) warn(entry.pluginId, SKIPPED_NEXT(name))
      return result
    } catch (error) {
      recordPluginError(entry.pluginId, error, { deferNotify: true })
      return called && downstream ? downstream : dispatch(index + 1, current)
    }
  }
  const result = dispatch(0, input as unknown as AnyListInput)
  return resolveList(name, result, stock, owners) as Output<K>
}

function resolveList<K extends ListHookName>(
  name: K,
  result: unknown[],
  stock: readonly ListItem<K>[],
  owners: ReadonlyMap<object, RegisteredHook>,
): ListItem<K>[] {
  const keyField = listHookKey(name)!
  const stockSet = new Set<unknown>(stock)
  const winners = new Map<string, Record<string, unknown>>()
  const order: string[] = []
  for (const item of result) {
    const record = item as Record<string, unknown>
    const owner = owners.get(record)
    const key = typeof record?.[keyField] === 'string' ? record[keyField] as string : ''
    if (!key) {
      if (owner) warn(owner.pluginId, `${name} entries need a non-empty "${keyField}"; one was dropped.`)
      continue
    }
    const current = winners.get(key)
    if (!current) {
      winners.set(key, record)
      order.push(key)
      continue
    }
    if (current === record) continue
    const keep = stockSet.has(current) ? current
      : stockSet.has(record) ? record
      : (owners.get(current)?.order ?? Infinity) <= (owners.get(record)?.order ?? Infinity) ? current : record
    const dropped = keep === current ? record : current
    winners.set(key, keep)
    const loser = owners.get(dropped)
    if (loser) warn(loser.pluginId, `${name} already has an entry with ${keyField} "${key}"; this plugin's entry was dropped. Change the existing entry instead of adding a second one.`)
  }

  return order.map(key => {
    const item = winners.get(key)!
    if (name === 'router.routes' && PROTECTED_ROUTES.has(key)) {
      const original = stock.find(route => (route as { path: string }).path === key)
      if (original && item !== original) {
        const owner = owners.get(item)
        if (owner) warn(owner.pluginId, `The ${key} route can't be changed by plugins.`)
        return original
      }
    }
    const owner = owners.get(item)
    return (owner ? withBoundary(item, owner.pluginId) : item) as ListItem<K>
  })
}

// Wrap plugin-owned entries once; the cache keeps wrapped objects stable while the plugin's entry is.
const wrapped = new WeakMap<object, object>()
function withBoundary(item: Record<string, unknown>, pluginId: string): object {
  const cached = wrapped.get(item)
  if (cached) return cached
  let next: object = item
  if (typeof item.render === 'function') {
    const render = item.render as () => ReactNode
    next = { ...item, render: () => pluginBoundary(pluginId, createElement(RenderOnce, { render })) }
  } else if ('element' in item) {
    next = { ...item, element: pluginBoundary(pluginId, item.element as ReactNode) }
  }
  if (typeof item.run === 'function') {
    const run = item.run as (...args: unknown[]) => unknown
    next = { ...next, run: (...args: unknown[]) => {
      try { return run(...args) } catch (error) { recordPluginError(pluginId, error) }
    } }
  }
  wrapped.set(item, next)
  return next
}

// Calls a plugin's render function inside the boundary, so errors it throws are caught too.
function RenderOnce({ render }: { render: () => ReactNode }) {
  return render()
}

/**
 * Renders a render hook. Each plugin's output sits in its own boundary; when it fails, the rest of the chain
 * renders in its place.
 */
export function renderHook<K extends PluginHookName>(
  name: K,
  props: Input<K>,
  base: (props: Input<K>) => ReactNode,
): ReactNode {
  const chain = activeChain(name)
  if (chain.length === 0) return base(props)
  const dispatch = (index: number, current: unknown): ReactNode => {
    if (index >= chain.length) return base(current as Input<K>)
    const entry = chain[index]!
    const fallback = () => dispatch(index + 1, current)
    try {
      const output = entry.handler(current, nextProps => dispatch(index + 1, nextProps), entry.ctx) as ReactNode
      return pluginBoundary(entry.pluginId, output, fallback, `plugin:${entry.pluginId}:${entry.id}`)
    } catch (error) {
      recordPluginError(entry.pluginId, error, { deferNotify: true })
      return fallback()
    }
  }
  return dispatch(0, props)
}

export function renderScopedHook<K extends 'plugin.settings'>(
  pluginId: string,
  name: K,
  props: Input<K>,
): ReactNode {
  const entry = hooksByName.get(name)?.find(item => item.pluginId === pluginId)
  if (!entry) return null
  try {
    return pluginBoundary(entry.pluginId, entry.handler(props, () => null, entry.ctx) as ReactNode, undefined, `plugin-scoped:${entry.id}`)
  } catch (error) {
    recordPluginError(entry.pluginId, error)
    return null
  }
}

/** Re-renders when plugins change. */
export function useHookValue<K extends Exclude<PluginHookName, ListHookName>>(
  name: K,
  input: Input<K>,
  base: (input: Input<K>) => Output<K>,
): Output<K> {
  usePluginRegistryVersion()
  return runHook(name, input, base)
}

/** Re-renders when plugins change. With a null input (context not ready yet) it returns no entries. */
export function useListHook<K extends ListHookName>(name: K, input: Input<K> | null): Output<K> {
  usePluginRegistryVersion()
  return input ? runListHook(name, input) : [] as unknown as Output<K>
}

export function useRenderHook<K extends PluginHookName>(name: K, props: Input<K>, base: (props: Input<K>) => ReactNode): ReactNode {
  usePluginRegistryVersion()
  return renderHook(name, props, base)
}

/** Toast routed through the `notices.toast` hook so plugins can change or replace notifications. */
export function notifyToast(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info'): void {
  runHook('notices.toast', { message, tone }, ({ message: text, tone: t }) => {
    if (t === 'success') toast.success(text)
    else if (t === 'warning') toast.warning(text)
    else if (t === 'error') toast.error(text)
    else toast.info(text)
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
  for (const listener of [...(eventListeners.get(event) ?? [])]) {
    try { listener(payload) } catch (err) { console.error(`[Folio plugin] "${event}" listener failed:`, err) }
  }
}

/** Test-only: forget every hook, error and warning. */
export function resetPluginRegistryForTest(): void {
  hooksByName.clear()
  clearAllPluginProblems()
  eventListeners.clear()
  runtimeEntries = []
  entriesListed = false
  notifyRegistry()
}
