// Builds each plugin in examples/plugins/<name> into public/examples/plugins/<name>.zip, plus index.json
// listing them for the Plugins page. Run with `npm run plugins:examples`; dev and build run it too.
//
// A plugin's source: manifest.json, src/hooks/<domain>.jsx for hook files, an optional src/index.jsx,
// and assets/ copied as is. Shared code may live anywhere in src/; esbuild splits it into chunks that
// the hook files import relatively, the way any bundler output would.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { build } from 'esbuild'
import { validatePluginManifest } from '../shared/plugins.ts'
import { createStoredZip } from '../frontend/plugins/zip.ts'

const root = new URL('..', import.meta.url).pathname
const examplesDir = join(root, 'examples/plugins')
const outDir = join(root, 'public/examples/plugins')
// Imports Folio provides to plugins at run time.
const HOST_MODULES = ['react', 'react-dom', 'react/jsx-runtime', 'react-router', '@folio/api', '@folio/ui', '@folio/host']

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

export interface ExamplePlugin {
  id: string
  name: string
  version: string
  description: string
  file: string
  sizeBytes: number
}

export async function buildExamplePlugin(dir: string): Promise<{ manifest: ExamplePlugin; files: Record<string, Uint8Array> }> {
  const src = join(dir, 'src')
  const entries = [
    ...filesUnder(join(src, 'hooks')).filter(path => /\.(jsx?|tsx?)$/.test(path)),
    ...['index.jsx', 'index.js'].map(name => join(src, name)).filter(existsSync),
  ]
  const result = await build({
    entryPoints: Object.fromEntries(entries.map(path => [relative(src, path).replace(/\.[jt]sx?$/, ''), path])),
    outdir: '/out',
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    external: HOST_MODULES,
    chunkNames: 'chunks/[name]-[hash]',
    write: false,
    logLevel: 'silent',
    legalComments: 'none',
  })
  const files: Record<string, Uint8Array> = {}
  for (const out of result.outputFiles) files[relative('/out', out.path)] = out.contents
  for (const path of filesUnder(join(dir, 'assets'))) files[relative(dir, path)] = readFileSync(path)
  const manifestText = readFileSync(join(dir, 'manifest.json'), 'utf8')
  files['manifest.json'] = new TextEncoder().encode(manifestText)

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
