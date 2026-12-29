// Builds each plugin in examples/plugins/<name> into public/examples/plugins/<name>.zip, plus index.json
// listing them for the Plugins page. Run with `npm run plugins:build`; dev and build run it too.
//
// Each example uses the source layout that scripts/plugin-harness/bundle.ts describes.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { packageFiles } from './plugin-harness/bundle.ts'
import { validatePluginManifest } from '../shared/plugins.ts'
import { createStoredZip } from '../frontend/plugins/zip.ts'

const root = new URL('..', import.meta.url).pathname
const examplesDir = join(root, 'examples/plugins')
const outDir = join(root, 'public/examples/plugins')

export interface ExamplePlugin {
  id: string
  name: string
  version: string
  description: string
  file: string
  sizeBytes: number
}

export async function buildExamplePlugin(dir: string): Promise<{ manifest: ExamplePlugin; files: Record<string, Uint8Array> }> {
  const files = await packageFiles(dir)
  const manifestText = readFileSync(join(dir, 'manifest.json'), 'utf8')

  const validation = validatePluginManifest(JSON.parse(manifestText), new Set(Object.keys(files)))
  if (!validation.ok) throw new Error(`${relative(root, dir)}: ${validation.message}`)
  const { manifest } = validation
  const name = relative(examplesDir, dir)
  return {
    manifest: {
      id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description ?? '',
      file: `${name}.zip`, sizeBytes: Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0),
    },
    files,
  }
}

export async function buildExamplePlugins(): Promise<ExamplePlugin[]> {
  // Keep the folder itself: Vite's dev server stops serving public/ files from a folder that was removed.
  mkdirSync(outDir, { recursive: true })
  const dirs = readdirSync(examplesDir).map(name => join(examplesDir, name)).filter(path => existsSync(join(path, 'manifest.json'))).sort()
  const index: ExamplePlugin[] = []
  for (const dir of dirs) {
    const { manifest, files } = await buildExamplePlugin(dir)
    writeFileSync(join(outDir, manifest.file), createStoredZip(files))
    index.push(manifest)
  }
  writeFileSync(join(outDir, 'index.json'), JSON.stringify({ plugins: index }, null, 2) + '\n')
  const current = new Set([...index.map(p => p.file), 'index.json'])
  for (const name of readdirSync(outDir)) if (!current.has(name)) rmSync(join(outDir, name))
  return index
}

if (import.meta.main) {
  const built = await buildExamplePlugins()
  console.log(`Built ${built.length} example plugins into ${relative(root, outDir)}: ${built.map(p => p.file).join(', ')}`)
}
