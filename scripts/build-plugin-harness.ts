// Bundles scripts/plugin-harness/folio-plugin.ts into public/help/files/folio-plugin.mjs, a single file a plugin
// author or coding agent downloads from <site>/help/files/folio-plugin.mjs. Run by npm run plugins:build.
import { mkdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { build } from 'esbuild'

const root = new URL('..', import.meta.url).pathname
const out = join(root, 'public/help/files/folio-plugin.mjs')

export async function buildPluginHarness(outfile = out): Promise<string> {
  mkdirSync(join(outfile, '..'), { recursive: true })
  await build({
    entryPoints: [join(root, 'scripts/plugin-harness/folio-plugin.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: ['playwright', 'playwright-core', 'esbuild'],
    banner: { js: '#!/usr/bin/env node\n// Folio plugin harness. Usage: node folio-plugin.mjs --help. Generated from scripts/plugin-harness in the Folio repository.' },
    legalComments: 'none',
    logLevel: 'silent',
  })
  return outfile
}

if (import.meta.main) {
  console.log(`Built ${relative(root, await buildPluginHarness())}`)
}
