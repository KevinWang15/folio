// Builds each plugin in examples/plugins/<name> into public/help/files/<name>-v<version>.zip, the downloads
// on Help's Example plugins page. Run with `npm run plugins:build`; dev and build run it too.
//
// Each example uses the source layout that scripts/plugin-harness/bundle.ts describes.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { packageFiles } from './plugin-harness/bundle.ts'
import { validatePluginManifest, type PluginManifest } from '../shared/plugins.ts'
import { createStoredZip } from '../frontend/plugins/zip.ts'

const root = new URL('..', import.meta.url).pathname
const examplesDir = join(root, 'examples/plugins')
const outDir = join(root, 'public/help/files')

/** The download name of an example: `writers-toolkit-v1.0.0.zip`. */
export const exampleZipName = (dir: string, version: string) => `${dir}-v${version}.zip`

export async function buildExamplePlugin(dir: string): Promise<{ manifest: PluginManifest; files: Record<string, Uint8Array> }> {
  const files = await packageFiles(dir)
  const validation = validatePluginManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')), new Set(Object.keys(files)))
  if (!validation.ok) throw new Error(`${relative(root, dir)}: ${validation.message}`)
  return { manifest: validation.manifest, files }
}

export async function buildExamplePlugins(): Promise<string[]> {
  // Keep the folder itself: Vite's dev server stops serving public/ files from a folder that was removed.
  mkdirSync(outDir, { recursive: true })
  const built: string[] = []
  for (const name of readdirSync(examplesDir).sort()) {
    const dir = join(examplesDir, name)
    if (!existsSync(join(dir, 'manifest.json'))) continue
    const { manifest, files } = await buildExamplePlugin(dir)
    const file = exampleZipName(name, manifest.version)
    writeFileSync(join(outDir, file), createStoredZip(files))
    built.push(file)
  }
  // Remove ZIPs of examples that were renamed or got a new version.
  for (const name of readdirSync(outDir)) if (name.endsWith('.zip') && !built.includes(name)) rmSync(join(outDir, name))
  return built
}

if (import.meta.main) {
  const built = await buildExamplePlugins()
  console.log(`Built ${built.length} example plugins into ${relative(root, outDir)}: ${built.join(', ')}`)
}
