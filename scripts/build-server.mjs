import { cp, mkdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
await rm(new URL('../dist/server/', import.meta.url), { recursive: true, force: true })
await build({
  absWorkingDir: root,
  entryPoints: ['backend/server.ts', 'backend/admin.ts'],
  outdir: 'dist/server',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  packages: 'external',
  tsconfig: 'tsconfig.node.json',
  sourcemap: true,
  logLevel: 'info',
})

// Copy SQL migrations alongside the bundled server so `dist/server/server.js` runs self-contained.
const migrationsSrc = fileURLToPath(new URL('../backend/migrations/', import.meta.url))
const migrationsDst = fileURLToPath(new URL('../dist/server/migrations/', import.meta.url))
await mkdir(migrationsDst, { recursive: true })
await cp(migrationsSrc, migrationsDst, { recursive: true })

// The bundled server serves Help as Markdown (/llms.txt, /help/<slug>.md) and its images.
await cp(fileURLToPath(new URL('../docs/help/', import.meta.url)), fileURLToPath(new URL('../dist/server/help/', import.meta.url)), { recursive: true })
