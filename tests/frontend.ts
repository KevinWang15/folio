import type { TestContext } from 'node:test'
import { createServer } from 'vite'

// Load browser modules with Folio's JSX and package resolution in Node tests.
export async function frontendServer(t: TestContext) {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  return vite
}
