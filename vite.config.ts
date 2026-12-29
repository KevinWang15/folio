import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { CROSS_ORIGIN_ISOLATION } from './shared/isolation.ts'

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist/client',
    // Preserve native CSS light-dark() across modern browsers.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
  },
  // The dev server isolates the app the way Folio's server does (backend/app.ts).
  preview: { headers: CROSS_ORIGIN_ISOLATION },
  server: {
    headers: CROSS_ORIGIN_ISOLATION,
    host: process.env.VITE_HOST ?? '127.0.0.1',
    proxy: {
      '/api': apiTarget,
      '/oauth': apiTarget,
      '/mcp': apiTarget,
      '/health': apiTarget,
      '/llms.txt': apiTarget,
      '/llms-full.txt': apiTarget,
      // Help as text and its images come from the API server; the pages themselves are the app's.
      '^/help/(?:.+\\.md|images/.+)$': apiTarget,
      '/ws': {
        target: apiTarget,
        ws: true,
      },
    },
  },
})
