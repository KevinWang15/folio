// Turns a plugin folder into the files of its package. Two layouts work:
// - built: manifest.json, index.js, hooks/<domain>.js and assets/ as Folio loads them;
// - source: manifest.json, src/hooks/<domain>.{js,jsx,ts,tsx}, optional src/index.*, and assets/.
//   esbuild bundles the source with code splitting, leaving the modules Folio provides external.
// Used by the example build and by folio-plugin.mjs, where esbuild comes from the plugin's own repository.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export const HOST_MODULES = ['react', 'react-dom', 'react/jsx-runtime', 'react-router', '@folio/api', '@folio/ui', '@folio/host']
const SKIPPED = new Set(['node_modules', '.git', '__MACOSX', 'src'])

function filesUnder(dir: string, skip = new Set<string>()): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).sort().flatMap(name => {
    if (name.startsWith('.') || skip.has(name) || name.endsWith('.zip')) return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path, skip) : [path]
  })
}

const posix = (path: string) => path.split(sep).join('/')

export async function packageFiles(dir: string): Promise<Record<string, Uint8Array>> {
  const src = join(dir, 'src')
  if (!existsSync(src)) {
    return Object.fromEntries(filesUnder(dir, SKIPPED).map(path => [posix(relative(dir, path)), readFileSync(path)]))
  }
  let esbuild: typeof import('esbuild')
  try {
    esbuild = await import('esbuild')
  } catch {
    throw new Error('This plugin has a src/ folder to bundle, which needs esbuild: npm i -D esbuild')
  }
  const entries = [
    ...filesUnder(join(src, 'hooks')).filter(path => /\.(jsx?|tsx?)$/.test(path)),
    ...['index.jsx', 'index.js', 'index.tsx', 'index.ts'].map(name => join(src, name)).filter(existsSync),
  ]
  const result = await esbuild.build({
    entryPoints: Object.fromEntries(entries.map(path => [posix(relative(src, path)).replace(/\.[jt]sx?$/, ''), path])),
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
  for (const out of result.outputFiles) files[posix(relative('/out', out.path))] = out.contents
  for (const path of filesUnder(join(dir, 'assets'))) files[posix(relative(dir, path))] = readFileSync(path)
  files['manifest.json'] = readFileSync(join(dir, 'manifest.json'))
  return files
}
