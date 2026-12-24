import {
  findReplacementConflicts,
  hookKind,
  hookLocation,
  isCompatiblePluginApiVersion,
  normalizePluginPath,
  PLUGIN_API_VERSION,
  PLUGIN_ENTRY_PATH,
  PLUGINS_BROADCAST_CHANNEL,
  resolveRelativePluginPath,
  type DiscoveredHookFile,
  type PluginHookName,
  type ReplacementConflict,
} from '#shared/plugins.ts'
import { ensurePluginBridge } from './bridge.ts'
import {
  clearAllPluginErrors,
  clearPluginError,
  emitPluginEvent,
  getPluginError,
  getPluginHostSnapshot,
  getRegisteredHooksForPlugin,
  isSafeModeUrl,
  onPluginEvent,
  recordPluginError,
  registerPluginHook,
  runAsyncHook,
  setPluginHostMeta,
  setStockCssDecision,
} from './registry.ts'
import { collectRelativeModuleImports, rewritePluginCssUrls, rewritePluginModuleSpecifiers } from './rewrite.ts'
import {
  disableAllStoredPlugins,
  getStoredPlugin,
  getStoredPluginFiles,
  installPluginZip,
  listStoredPlugins,
  pluginKvClear,
  pluginKvDelete,
  pluginKvGet,
  pluginKvSet,
  reorderStoredPlugins,
  setStoredPluginEnabled,
  syncActivePluginsFlag,
  uninstallStoredPlugin,
  type StoredPluginRecord,
} from './storage.ts'
import type { Dispose, PluginContext, PluginHookMap, PluginRuntimeEntry, StockCssDecision } from './types.ts'
import type { ExtractedZipFile } from './zip.ts'

interface LoadedPlugin {
  record: StoredPluginRecord
  ctx: PluginContext
  disposers: Dispose[]
  abortController: AbortController
  buildModuleUrl: (path: string) => string
  addStyles: () => Promise<void>
}

const loadedPlugins = new Map<string, LoadedPlugin>()
let replacementConflicts = new Map<string, ReplacementConflict[]>()
let lifecycleQueue: Promise<unknown> = Promise.resolve()
let crossTabChannel: BroadcastChannel | null = null

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = lifecycleQueue.then(fn, fn)
  lifecycleQueue = next.catch(() => undefined)
  return next
}

const isRunnable = (r: StoredPluginRecord) =>
  r.enabled && isCompatiblePluginApiVersion(r.manifest.pluginApiVersion, PLUGIN_API_VERSION)

const isJsModule = (path: string) => path.endsWith('.js') || path.endsWith('.mjs')

function createInstance(record: StoredPluginRecord, files: Map<string, ExtractedZipFile>): LoadedPlugin {
  const bridgeUrls = ensurePluginBridge()
  const disposers: Dispose[] = []
  const abortController = new AbortController()
  const assetUrls = new Map<string, string>()
  const moduleUrls = new Map<string, string>()
  const resolving = new Set<string>()
  const decoder = new TextDecoder('utf-8')

  const getFile = (rawPath: string) => {
    const normalized = normalizePluginPath(rawPath)
    const found = normalized ? files.get(normalized) : undefined
    if (!found) throw new Error(`Plugin "${record.id}" asset not found: ${rawPath}`)
    return found
  }

  const getAssetUrl = (rawPath: string): string => {
    const file = getFile(rawPath)
    const cached = assetUrls.get(file.path)
    if (cached) return cached
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mime }))
    assetUrls.set(file.path, url)
    disposers.push(() => URL.revokeObjectURL(url))
    return url
  }

  const buildModuleUrl = (rawPath: string): string => {
    const normalized = normalizePluginPath(rawPath)
    if (!normalized) throw new Error(`Invalid module path "${rawPath}"`)
    const cached = moduleUrls.get(normalized)
    if (cached) return cached
    const file = files.get(normalized)
    if (!file) throw new Error(`Module "${normalized}" not found in plugin "${record.id}"`)
    if (!isJsModule(normalized)) return getAssetUrl(normalized)
    if (resolving.has(normalized)) throw new Error(`Circular import at "${normalized}"`)
    resolving.add(normalized)
    try {
      const source = decoder.decode(file.bytes)
      for (const dep of collectRelativeModuleImports(source, normalized)) {
        if (files.has(dep) && isJsModule(dep) && !moduleUrls.has(dep)) buildModuleUrl(dep)
      }
      const rewritten = rewritePluginModuleSpecifiers(source, normalized, (spec, fromPath) => {
        const host = bridgeUrls.get(spec)
        if (host) return host
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const target = resolveRelativePluginPath(fromPath, spec)
          if (!target || !files.has(target)) return null
          return isJsModule(target) ? buildModuleUrl(target) : getAssetUrl(target)
        }
        return null
      })
      const blobUrl = URL.createObjectURL(new Blob([rewritten], { type: 'text/javascript; charset=utf-8' }))
      moduleUrls.set(normalized, blobUrl)
      disposers.push(() => URL.revokeObjectURL(blobUrl))
      return blobUrl
    } finally {
      resolving.delete(normalized)
    }
  }

  let stylesAdded = false
  const addStyles = async () => {
    if (stylesAdded) return
    stylesAdded = true
    const loads: Array<Promise<void>> = []
    for (const stylePath of record.manifest.styles ?? []) {
      const file = getFile(stylePath)
      const rewritten = rewritePluginCssUrls(decoder.decode(file.bytes), file.path, target => (files.has(target) ? getAssetUrl(target) : null))
      const cssUrl = URL.createObjectURL(new Blob([rewritten], { type: 'text/css; charset=utf-8' }))
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = cssUrl
      link.dataset.flPlugin = record.id
      const loaded = new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 4_000)
        const done = () => { clearTimeout(timer); resolve() }
        link.addEventListener('load', done, { once: true })
        link.addEventListener('error', done, { once: true })
      })
      document.head.appendChild(link)
      loads.push(loaded)
      disposers.push(() => { link.remove(); URL.revokeObjectURL(cssUrl) })
    }
    if (loads.length > 0) await Promise.all(loads)
  }

  const ctx: PluginContext = {
    plugin: { id: record.id, version: record.manifest.version },
    assets: {
      has: rawPath => { const n = normalizePluginPath(rawPath); return n !== null && files.has(n) },
      url: getAssetUrl,
      json: <T = unknown>(rawPath: string) => Promise.resolve(JSON.parse(decoder.decode(getFile(rawPath).bytes)) as T),
    },
    storage: {
      get: <T = unknown>(key: string) => pluginKvGet<T>(record.id, key),
      set: (key, value) => pluginKvSet(record.id, key, value),
      delete: key => pluginKvDelete(record.id, key),
      clear: () => pluginKvClear(record.id),
    },
    events: {
      on: (event, listener) => {
        const off = onPluginEvent(event, listener)
        disposers.push(off)
        return off
      },
      emit: emitPluginEvent,
    },
    ai: {
      async status() {
        const mod = await import('../ai/host.ts')
        return mod.aiStatus()
      },
      async run(options) {
        const mod = await import('../ai/host.ts')
        return mod.runAi(options, abortController.signal)
      },
    },
    log: {
      debug: (...args) => console.debug(`[Plugin:${record.id}]`, ...args),
      info: (...args) => console.info(`[Plugin:${record.id}]`, ...args),
      warn: (...args) => console.warn(`[Plugin:${record.id}]`, ...args),
      error: (...args) => console.error(`[Plugin:${record.id}]`, ...args),
    },
  }

  return { record, ctx, disposers, abortController, buildModuleUrl, addStyles }
}

function deactivate(id: string): void {
  const loaded = loadedPlugins.get(id)
  if (!loaded) return
  loadedPlugins.delete(id)
  loaded.abortController.abort()
  for (const dispose of [...loaded.disposers].reverse()) {
    try { dispose() } catch { /* ignore */ }
  }
  loaded.disposers.length = 0
}

function bindHooks(
  instance: LoadedPlugin,
  hookFile: DiscoveredHookFile,
  mod: Record<string, unknown>,
  filter: (name: PluginHookName) => boolean,
): void {
  const byExport = new Map(hookFile.targets.map(t => [hookLocation(t).exportName, t]))
  for (const [exportName, handler] of Object.entries(mod)) {
    const target = byExport.get(exportName)
    if (!target || typeof handler !== 'function') {
      throw new Error(`${hookFile.path} exports unknown hook "${exportName}".`)
    }
    if (!filter(target)) continue
    const replaces = instance.record.manifest.replaces?.includes(target) ?? false
    instance.disposers.push(registerPluginHook(instance.record.id, instance.record.order, target, handler as PluginHookMap[typeof target], instance.ctx, replaces))
  }
}

async function activateRuntime(instance: LoadedPlugin): Promise<void> {
  await instance.addStyles()
  for (const hookFile of instance.record.hookFiles) {
    const mod = await import(/* @vite-ignore */ instance.buildModuleUrl(hookFile.path)) as Record<string, unknown>
    bindHooks(instance, hookFile, mod, t => hookKind(t) !== 'boot')
  }
  if (instance.ctx.assets.has(PLUGIN_ENTRY_PATH)) {
    const mod = await import(/* @vite-ignore */ instance.buildModuleUrl(PLUGIN_ENTRY_PATH)) as Record<string, unknown>
    const stray = Object.keys(mod).filter(k => k !== 'activate' && k !== 'default')
    if (stray.length > 0) {
      throw new Error(`${PLUGIN_ENTRY_PATH} exports unsupported symbol(s): ${stray.join(', ')}.`)
    }
    if (mod.activate !== undefined && typeof mod.activate !== 'function') {
      throw new Error(`${PLUGIN_ENTRY_PATH} "activate" export must be a function.`)
    }
    if (typeof mod.activate === 'function') {
      const cleanup: unknown = await (mod.activate as (ctx: PluginContext) => unknown)(instance.ctx)
      if (typeof cleanup === 'function') instance.disposers.push(cleanup as Dispose)
    }
  }
}

async function publishEntries(records?: StoredPluginRecord[]): Promise<PluginRuntimeEntry[]> {
  const all = records ?? await listStoredPlugins()
  const safeMode = getPluginHostSnapshot().safeMode
  const entries: PluginRuntimeEntry[] = all.map(rec => {
    const compatible = isCompatiblePluginApiVersion(rec.manifest.pluginApiVersion, PLUGIN_API_VERSION)
    let status: PluginRuntimeEntry['status']
    let error = getPluginError(rec.id)
    if (!compatible) {
      status = 'incompatible'
      error = `Requires Folio Plugin API v${PLUGIN_API_VERSION}, found v${String(rec.manifest.pluginApiVersion)}.`
    } else if (safeMode && rec.enabled) status = 'safeMode'
    else if (!rec.enabled) status = 'disabled'
    else if (replacementConflicts.has(rec.id)) status = 'conflict'
    else if (error) status = 'error'
    else if (loadedPlugins.has(rec.id)) status = 'active'
    else status = 'disabled'

    return {
      id: rec.id,
      manifest: rec.manifest,
      hookFiles: rec.hookFiles,
      hasBootHooks: rec.hasBootHooks,
      enabled: rec.enabled,
      order: rec.order,
      status,
      ...(error !== undefined && { error }),
      ...(status === 'conflict' && {
        conflicts: replacementConflicts.get(rec.id)!.map(c => ({
          ...c,
          ownerName: all.find(o => o.id === c.ownerId)?.manifest.name ?? c.ownerId,
        })),
      }),
      registeredHooks: getRegisteredHooksForPlugin(rec.id),
    }
  })
  setPluginHostMeta({ entries })
  return entries
}

async function activateStored(record: StoredPluginRecord, preloaded?: Map<string, ExtractedZipFile>): Promise<void> {
  deactivate(record.id)
  clearPluginError(record.id)
  if (replacementConflicts.has(record.id)) return
  try {
    ensurePluginBridge()
    const files = preloaded ?? await getStoredPluginFiles(record.id)
    const instance = createInstance(record, files)
    loadedPlugins.set(record.id, instance)
    await activateRuntime(instance)
  } catch (error) {
    deactivate(record.id)
    recordPluginError(record.id, error)
  }
}

/**
 * Reconciles running plugin instances against stored records and replacement conflicts:
 * deactivates disabled/removed/conflicted plugins, and wakes up previously conflicted plugins
 * whose conflict has now been resolved!
 */
async function settleRunningPlugins(
  all: readonly StoredPluginRecord[],
  preloaded?: { id: string; files: Map<string, ExtractedZipFile> },
): Promise<void> {
  replacementConflicts = findReplacementConflicts(all.filter(isRunnable))
  const safeMode = getPluginHostSnapshot().safeMode
  const byId = new Map(all.map(r => [r.id, r]))

  for (const id of [...loadedPlugins.keys()]) {
    const rec = byId.get(id)
    const loaded = loadedPlugins.get(id)
    if (
      !rec
      || safeMode
      || !isRunnable(rec)
      || replacementConflicts.has(id)
      || loaded?.record.updatedAt !== rec.updatedAt
      || loaded?.record.order !== rec.order
    ) {
      deactivate(id)
    }
  }

  if (safeMode) return

  for (const rec of all) {
    if (!isRunnable(rec) || replacementConflicts.has(rec.id)) continue
    if (!loadedPlugins.has(rec.id)) {
      const files = preloaded?.id === rec.id ? preloaded.files : undefined
      await activateStored(rec, files)
    }
  }
}

function ensureCrossTabSync(): void {
  if (crossTabChannel || typeof BroadcastChannel === 'undefined') return
  try {
    crossTabChannel = new BroadcastChannel(PLUGINS_BROADCAST_CHANNEL)
    crossTabChannel.onmessage = () => {
      void reconcilePluginsFromStorage()
    }
  } catch { /* ignore */ }
}

function reconcilePluginsFromStorage(): Promise<PluginRuntimeEntry[]> {
  return withLock(async () => {
    const all = await listStoredPlugins()
    await settleRunningPlugins(all)
    return publishEntries(all)
  })
}

export async function bootActivePlugins(loadStockCss: (decision: StockCssDecision) => Promise<void>): Promise<StockCssDecision> {
  ensureCrossTabSync()
  const safeMode = isSafeModeUrl()
  const records = await listStoredPlugins()
  if (safeMode) {
    setPluginHostMeta({ safeMode: true, booted: true })
    await publishEntries(records)
    const stock: StockCssDecision = { app: true, fonts: true, markdown: true }
    setStockCssDecision(stock)
    await loadStockCss(stock)
    return stock
  }
  ensurePluginBridge()
  replacementConflicts = findReplacementConflicts(records.filter(isRunnable))
  const bootInstances: LoadedPlugin[] = []
  for (const record of records) {
    if (!isRunnable(record) || replacementConflicts.has(record.id)) continue
    try {
      const files = await getStoredPluginFiles(record.id)
      const instance = createInstance(record, files)
      loadedPlugins.set(record.id, instance)
      clearPluginError(record.id)
      for (const hookFile of record.hookFiles) {
        if (!hookFile.targets.some(t => hookKind(t) === 'boot')) continue
        const mod = await import(/* @vite-ignore */ instance.buildModuleUrl(hookFile.path)) as Record<string, unknown>
        bindHooks(instance, hookFile, mod, t => hookKind(t) === 'boot')
      }
      bootInstances.push(instance)
    } catch (error) {
      deactivate(record.id)
      recordPluginError(record.id, error)
    }
  }
  const decision = await runAsyncHook('boot.stockCss', { app: true, fonts: true, markdown: true }, v => v)
  setStockCssDecision(decision)
  await loadStockCss(decision)
  for (const inst of bootInstances) {
    if (loadedPlugins.has(inst.record.id)) await inst.addStyles().catch(e => { deactivate(inst.record.id); recordPluginError(inst.record.id, e) })
  }
  await runAsyncHook('boot.beforeMount', { stockCss: decision }, () => undefined)
  for (const inst of bootInstances) {
    if (loadedPlugins.has(inst.record.id)) await activateRuntime(inst).catch(e => { deactivate(inst.record.id); recordPluginError(inst.record.id, e) })
  }
  setPluginHostMeta({ safeMode: false, booted: true })
  await publishEntries(records)
  return decision
}

export async function syncPluginList(): Promise<PluginRuntimeEntry[]> {
  ensureCrossTabSync()
  const all = await listStoredPlugins()
  syncActivePluginsFlag(all, false)
  return publishEntries(all)
}

export function installAndActivatePluginZip(file: File | ArrayBuffer) {
  return withLock(async () => {
    const { record, previousRecord, upgraded, files } = await installPluginZip(file)
    const safeMode = getPluginHostSnapshot().safeMode
    clearPluginError(record.id)
    const all = await listStoredPlugins()
    await settleRunningPlugins(all, { id: record.id, files })
    const bootChanged = (record.hasBootHooks || previousRecord?.hasBootHooks) && !safeMode
    if (bootChanged) setPluginHostMeta({ needsReload: true })
    await publishEntries(all)
    return { record, upgraded, needsReload: Boolean(bootChanged) }
  })
}

export function togglePluginEnabled(id: string, enabled: boolean) {
  return withLock(async () => {
    const updated = await setStoredPluginEnabled(id, enabled)
    if (!updated) return
    clearPluginError(id)
    const all = await listStoredPlugins()
    await settleRunningPlugins(all)
    if (updated.hasBootHooks && !getPluginHostSnapshot().safeMode) setPluginHostMeta({ needsReload: true })
    await publishEntries(all)
  })
}

export function reorderActivePlugins(orderedIds: readonly string[]) {
  return withLock(async () => {
    const all = await reorderStoredPlugins(orderedIds)
    for (const id of [...loadedPlugins.keys()]) deactivate(id)
    await settleRunningPlugins(all)
    if (all.some(r => r.enabled && r.hasBootHooks) && !getPluginHostSnapshot().safeMode) {
      setPluginHostMeta({ needsReload: true })
    }
    await publishEntries(all)
  })
}

export function uninstallPlugin(id: string) {
  return withLock(async () => {
    const existing = await getStoredPlugin(id)
    deactivate(id)
    clearPluginError(id)
    await uninstallStoredPlugin(id)
    const all = await listStoredPlugins()
    await settleRunningPlugins(all)
    if (existing?.hasBootHooks && !getPluginHostSnapshot().safeMode) setPluginHostMeta({ needsReload: true })
    await publishEntries(all)
  })
}

export function disableAllPlugins() {
  return withLock(async () => {
    const before = await listStoredPlugins()
    const hadBoot = before.some(r => r.enabled && r.hasBootHooks)
    for (const id of [...loadedPlugins.keys()]) deactivate(id)
    clearAllPluginErrors()
    const all = await disableAllStoredPlugins()
    replacementConflicts = new Map()
    if (hadBoot && !getPluginHostSnapshot().safeMode) setPluginHostMeta({ needsReload: true })
    await publishEntries(all)
  })
}
