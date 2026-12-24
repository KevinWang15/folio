/**
 * Shared contract for Folio's client-side browser plugin system (`PLUGIN_API_VERSION = 1`).
 *
 * Plugins are ZIP archives stored locally in IndexedDB, managed at `/plugins`, and executed
 * inside the same JavaScript runtime with zero overhead when no plugin is enabled.
 */

export const PLUGIN_API_VERSION = 1 as const
export const PLUGINS_ACTIVE_STORAGE_KEY = 'folio:plugins:active'
export const PLUGINS_BROADCAST_CHANNEL = 'folio:plugins'
export const PLUGIN_SAFE_MODE_PARAM = 'safeMode'
export const PLUGIN_MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
export const PLUGIN_MAX_FILES = 500
export const PLUGIN_ENTRY_PATH = 'index.js'

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export const PLUGIN_HOOKS = {
  'boot.stockCss': { kind: 'boot' },
  'boot.beforeMount': { kind: 'boot' },
  'request.intercept': { kind: 'value' },
  'shell.layout': { kind: 'render' },
  'shell.sidebar': { kind: 'render' },
  'shell.sidebarItems': { kind: 'list', key: 'id' },
  'shell.topbar': { kind: 'render' },
  'shell.topbarActions': { kind: 'list', key: 'id' },
  'shell.overlays': { kind: 'list', key: 'id' },
  'router.routes': { kind: 'list', key: 'path' },
  'search.dialog': { kind: 'render' },
  'search.results': { kind: 'value' },
  'editor.configure': { kind: 'value' },
  'editor.toolbarActions': { kind: 'list', key: 'id' },
  'doc.sidebarPanels': { kind: 'list', key: 'id' },
  'ask.systemPrompt': { kind: 'value' },
  'notices.toast': { kind: 'value' },
  'plugin.settings': { kind: 'scoped' },
} as const satisfies Record<string, { kind: 'boot' | 'render' | 'value' | 'list' | 'scoped'; key?: 'id' | 'path' }>

export type PluginHookName = keyof typeof PLUGIN_HOOKS
export type PluginHookKind = (typeof PLUGIN_HOOKS)[PluginHookName]['kind']

export const PLUGIN_HOOK_NAMES = Object.keys(PLUGIN_HOOKS) as PluginHookName[]

function isPluginHookName(value: string): value is PluginHookName {
  return Object.hasOwn(PLUGIN_HOOKS, value)
}

export function hookKind(name: PluginHookName): PluginHookKind {
  return PLUGIN_HOOKS[name].kind
}

export function listHookKey(name: PluginHookName): 'id' | 'path' | undefined {
  const spec = PLUGIN_HOOKS[name]
  return 'key' in spec ? spec.key : undefined
}

/**
 * Deduplicate list-hook results by their declared key (`id` or `path`).
 * When a plugin prepends or injects an item sharing a key with a built-in host
 * item from `baseInput`, the host item wins so built-in routes and slots cannot
 * be hijacked; otherwise the first plugin item wins.
 */
export function dedupeListResult<T>(name: PluginHookName, result: T, baseInput?: unknown): T {
  const key = listHookKey(name)
  if (!key || !Array.isArray(result)) return result

  const hostByKey = new Map<string, unknown>()
  if (Array.isArray(baseInput)) {
    for (const item of baseInput) {
      if (!isPlainRecord(item)) continue
      const k = item[key]
      if (typeof k === 'string' && k.length > 0 && !hostByKey.has(k)) {
        hostByKey.set(k, item)
      }
    }
  }

  const seen = new Set<string>()
  const deduped: unknown[] = []
  for (const item of result) {
    if (!isPlainRecord(item)) {
      deduped.push(item)
      continue
    }
    const k = item[key]
    if (typeof k !== 'string' || k.length === 0) {
      deduped.push(item)
      continue
    }
    if (seen.has(k)) continue
    seen.add(k)
    deduped.push(hostByKey.has(k) ? hostByKey.get(k) : item)
  }

  if (name === 'router.routes' && hostByKey.has('/plugins') && !seen.has('/plugins')) {
    deduped.push(hostByKey.get('/plugins'))
  }

  return deduped as T
}

export function hookLocation(name: PluginHookName): { domain: string; exportName: string } {
  const dot = name.indexOf('.')
  return { domain: name.slice(0, dot), exportName: name.slice(dot + 1) }
}

const HOOKS_BY_DOMAIN = new Map<string, PluginHookName[]>()
for (const name of PLUGIN_HOOK_NAMES) {
  const { domain } = hookLocation(name)
  HOOKS_BY_DOMAIN.set(domain, [...(HOOKS_BY_DOMAIN.get(domain) ?? []), name])
}

export interface PluginManifest {
  pluginApiVersion: number
  id: string
  name: string
  version: string
  description?: string
  author?: string
  styles?: string[]
  icon?: string
  replaces?: PluginHookName[]
}

export interface DiscoveredHookFile {
  path: string
  targets: readonly PluginHookName[]
}

export type ManifestValidationErrorCode =
  | 'invalidJson'
  | 'invalidManifest'
  | 'unsupportedApiVersion'
  | 'unknownHookFile'
  | 'missingStyle'
  | 'missingIcon'

export type ManifestValidationResult =
  | {
    ok: true
    manifest: PluginManifest
    hookFiles: DiscoveredHookFile[]
    hasBootHooks: boolean
  }
  | {
    ok: false
    code: ManifestValidationErrorCode
    message: string
    foundVersion?: unknown
    expectedVersion?: number
  }

const MANIFEST_FIELDS = new Set<string>([
  'pluginApiVersion', 'id', 'name', 'version', 'description', 'author', 'styles', 'icon', 'replaces',
])

export function normalizePluginPath(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\\') || trimmed.includes('\0')) return null
  if (/^[a-zA-Z]:/.test(trimmed)) return null
  const stripped = trimmed.replace(/^\/+/, '').replace(/^\.\//, '')
  if (!stripped) return null
  const parts = stripped.split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    resolved.push(part)
  }
  return resolved.length > 0 ? resolved.join('/') : null
}

export function resolveRelativePluginPath(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null
  const baseParts = fromFile.split('/').slice(0, -1)
  const relParts = specifier.split('/')
  const resolved = [...baseParts]
  for (const segment of relParts) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (resolved.length === 0) return null
      resolved.pop()
    } else {
      resolved.push(segment)
    }
  }
  return resolved.length > 0 ? resolved.join('/') : null
}

export function isCompatiblePluginApiVersion(version: unknown, expected: number = PLUGIN_API_VERSION): boolean {
  return typeof version === 'number' && Number.isInteger(version) && version === expected
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(record: Record<string, unknown>, key: string, maxLen: number): string | undefined | null {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) return null
  return trimmed
}

export function validatePluginManifest(
  raw: unknown,
  availablePaths: ReadonlySet<string>,
  expectedApiVersion: number = PLUGIN_API_VERSION,
): ManifestValidationResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.json must be a JSON object.' }
  }

  const apiVersion = raw.pluginApiVersion
  if (!isCompatiblePluginApiVersion(apiVersion, expectedApiVersion)) {
    return {
      ok: false,
      code: 'unsupportedApiVersion',
      foundVersion: apiVersion,
      expectedVersion: expectedApiVersion,
      message: typeof apiVersion === 'number' && Number.isInteger(apiVersion)
        ? `Incompatible plugin API version: plugin targets v${apiVersion}, but Folio requires v${expectedApiVersion}.`
        : `manifest.json must declare integer "pluginApiVersion": ${expectedApiVersion}.`,
    }
  }

  const unknownField = Object.keys(raw).find(key => !MANIFEST_FIELDS.has(key))
  if (unknownField !== undefined) {
    return { ok: false, code: 'invalidManifest', message: `Unknown field "${unknownField}" in manifest.json.` }
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!PLUGIN_ID_PATTERN.test(id)) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.id must be 1-64 lowercase alphanumeric characters (plus ., _, -).' }
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name || name.length > 100) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.name must be a non-empty string (<= 100 chars).' }
  }

  const version = typeof raw.version === 'string' ? raw.version.trim() : ''
  if (!version || version.length > 40) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.version must be a non-empty string (<= 40 chars).' }
  }

  const description = optionalString(raw, 'description', 400)
  if (description === null) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.description must be a non-empty string (<= 400 chars).' }
  }

  const author = optionalString(raw, 'author', 100)
  if (author === null) {
    return { ok: false, code: 'invalidManifest', message: 'manifest.author must be a non-empty string (<= 100 chars).' }
  }

  let styles: string[] | undefined
  if (raw.styles !== undefined) {
    if (!Array.isArray(raw.styles) || !raw.styles.every((item): item is string => typeof item === 'string')) {
      return { ok: false, code: 'invalidManifest', message: 'manifest.styles must be an array of relative CSS paths.' }
    }
    styles = []
    for (const styleRaw of raw.styles) {
      const normalized = normalizePluginPath(styleRaw)
      if (!normalized || !normalized.endsWith('.css')) {
        return { ok: false, code: 'invalidManifest', message: `Plugin stylesheet "${styleRaw}" must be a relative .css path.` }
      }
      if (!availablePaths.has(normalized)) {
        return { ok: false, code: 'missingStyle', message: `Plugin stylesheet "${styleRaw}" was not found in the ZIP archive.` }
      }
      styles.push(normalized)
    }
  }

  let icon: string | undefined
  if (raw.icon !== undefined) {
    if (typeof raw.icon !== 'string') {
      return { ok: false, code: 'invalidManifest', message: 'manifest.icon must be a relative asset path string.' }
    }
    const normalized = normalizePluginPath(raw.icon)
    if (!normalized || !availablePaths.has(normalized)) {
      return { ok: false, code: 'missingIcon', message: `Plugin icon "${raw.icon}" was not found in the ZIP archive.` }
    }
    icon = normalized
  }

  let replaces: PluginHookName[] | undefined
  if (raw.replaces !== undefined) {
    if (!Array.isArray(raw.replaces) || !raw.replaces.every((item): item is string => typeof item === 'string')) {
      return { ok: false, code: 'invalidManifest', message: 'manifest.replaces must be an array of hook names.' }
    }
    for (const hookName of raw.replaces) {
      if (!isPluginHookName(hookName)) {
        return { ok: false, code: 'invalidManifest', message: `Unknown hook "${hookName}" in manifest.replaces.` }
      }
    }
    replaces = [...new Set(raw.replaces as PluginHookName[])]
  }

  const hookFiles: DiscoveredHookFile[] = []
  for (const path of [...availablePaths].sort()) {
    const match = /^hooks\/([^/]+)\.js$/.exec(path)
    if (!match) continue
    const targets = HOOKS_BY_DOMAIN.get(match[1])
    if (!targets) {
      return {
        ok: false,
        code: 'unknownHookFile',
        message: `"${path}" is not a valid hook file. Hooks live in hooks/<domain>.js (${[...HOOKS_BY_DOMAIN.keys()].map(d => `${d}.js`).join(', ')}).`,
      }
    }
    hookFiles.push({ path, targets })
  }
  const hasBootHooks = hookFiles.some(file => file.targets.some(target => hookKind(target) === 'boot'))

  const manifest: PluginManifest = {
    pluginApiVersion: expectedApiVersion,
    id,
    name,
    version,
    ...(description !== undefined && { description }),
    ...(author !== undefined && { author }),
    ...(styles !== undefined && { styles }),
    ...(icon !== undefined && { icon }),
    ...(replaces !== undefined && replaces.length > 0 && { replaces }),
  }

  return { ok: true, manifest, hookFiles, hasBootHooks }
}

export interface ReplacementConflict {
  hook: PluginHookName
  ownerId: string
}

export function findReplacementConflicts(
  plugins: ReadonlyArray<{ id: string; manifest: Pick<PluginManifest, 'replaces'> }>,
): Map<string, ReplacementConflict[]> {
  const owners = new Map<PluginHookName, string>()
  const conflicts = new Map<string, ReplacementConflict[]>()
  for (const plugin of plugins) {
    const claims = plugin.manifest.replaces ?? []
    const lost = claims
      .filter(hook => owners.has(hook))
      .map(hook => ({ hook, ownerId: owners.get(hook)! }))
    if (lost.length > 0) {
      conflicts.set(plugin.id, lost)
      continue
    }
    for (const hook of claims) owners.set(hook, plugin.id)
  }
  return conflicts
}
