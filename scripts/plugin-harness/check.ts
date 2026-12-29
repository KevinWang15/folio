// Folio's checks on a plugin package, plus two that Folio only finds at run time: what hook files export
// and what modules import. Used by folio-plugin.mjs and by the example plugin tests.
import { resolveRelativePath } from '../../shared/paths.ts'
import {
  hookLocation,
  PLUGIN_HOST_MODULES,
  PLUGIN_MAX_FILES,
  PLUGIN_MAX_UNCOMPRESSED_BYTES,
  validatePluginManifest,
} from '../../shared/plugins.ts'
import { rewritePluginModuleSpecifiers } from '../../frontend/plugins/rewrite.ts'

const HOST_MODULES: ReadonlySet<string> = new Set(PLUGIN_HOST_MODULES)

/** Names an ES module exports: `export function x`, `export const x`, and `export { a as b }`. */
function exportedNames(source: string): string[] {
  const listed = [...source.matchAll(/export\s*\{([^}]*)\}/g)]
    .flatMap(m => m[1]!.split(',').map(part => part.trim().split(/\s+as\s+/).at(-1)!).filter(Boolean))
  const declared = [...source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]!)
  return [...listed, ...declared]
}

/** Checks a package's files by path, and throws an Error that says what to fix. */
export function checkPluginPackage(files: Record<string, Uint8Array>) {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const manifestBytes = files['manifest.json']
  if (!manifestBytes) throw new Error('manifest.json is missing')
  let raw: unknown
  try { raw = JSON.parse(decode(manifestBytes)) } catch { throw new Error('manifest.json is not valid JSON') }
  const result = validatePluginManifest(raw, new Set(Object.keys(files)))
  if (!result.ok) throw new Error(result.message)
  const count = Object.keys(files).length
  const bytes = Object.values(files).reduce((sum, file) => sum + file.byteLength, 0)
  if (count > PLUGIN_MAX_FILES) throw new Error(`the package has ${count} files; the limit is ${PLUGIN_MAX_FILES}`)
  if (bytes > PLUGIN_MAX_UNCOMPRESSED_BYTES) throw new Error(`the package is ${bytes} bytes; the limit is ${PLUGIN_MAX_UNCOMPRESSED_BYTES}`)
  for (const hookFile of result.hookFiles) {
    const allowed = new Set(hookFile.targets.map(target => hookLocation(target).exportName))
    for (const name of exportedNames(decode(files[hookFile.path]!))) {
      if (!allowed.has(name)) {
        throw new Error(`${hookFile.path} exports "${name}". A hook file may export only these hooks: ${[...allowed].join(', ')}. Move other exports to another module.`)
      }
    }
  }
  for (const [path, file] of Object.entries(files)) {
    if (!/\.m?js$/.test(path)) continue
    rewritePluginModuleSpecifiers(decode(file), path, spec => {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = resolveRelativePath(path, spec)
        if (target === null || !files[target]) throw new Error(`${path} imports ${spec}, which is not in the package`)
      } else if (!HOST_MODULES.has(spec) && !/^(https?:|data:|blob:)/.test(spec)) {
        throw new Error(`${path} imports "${spec}". Bundle it, or import only what Folio provides: ${PLUGIN_HOST_MODULES.join(', ')}`)
      }
      return null
    })
  }
  return { manifest: result.manifest, hookFiles: result.hookFiles, count, bytes }
}
