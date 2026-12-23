import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { hasActivePluginsFlag, isSafeModeUrl, setPluginHostMeta } from './plugins/registry.ts'
import type { StockCssDecision } from './plugins/types.ts'

async function loadStockCss(decision: StockCssDecision): Promise<void> {
  const loads: Array<Promise<unknown>> = []
  if (decision.fonts) {
    loads.push(
      import('@fontsource-variable/inter'),
      import('@fontsource-variable/jetbrains-mono'),
    )
  }
  if (decision.app) {
    loads.push(import('./styles/index.scss'))
  }
  await Promise.all(loads)
}

async function start() {
  // Zero-plugin fast path: skip IndexedDB entirely when no active plugins exist and not in safe mode.
  if (!isSafeModeUrl() && !hasActivePluginsFlag()) {
    await loadStockCss({ app: true, fonts: true, markdown: true })
    setPluginHostMeta({ booted: true, safeMode: false })
  } else {
    const { bootActivePlugins } = await import('./plugins/runtime.ts')
    await bootActivePlugins(loadStockCss)
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void start()
