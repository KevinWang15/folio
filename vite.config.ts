import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist/client',
    // Preserve native CSS light-dark() across modern browsers.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
  },
  server: {
    host: process.env.VITE_HOST ?? '127.0.0.1',
    proxy: {
      '/api': apiTarget,
      '/oauth': apiTarget,
      '/mcp': apiTarget,
      '/health': apiTarget,
      '/ws': {
        target: apiTarget,
        ws: true,
      },
    },
  },
})
