import { applyLanguage, startLanguage } from './i18n/language.ts'
import { prefetchSession } from './session/bootSession.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { WindowTitleBar } from './components/WindowTitleBar.tsx'
import { withBase } from './lib/base.ts'
import { hasActivePluginsFlag, isSafeModeUrl, setPluginHostMeta } from './plugins/registry.ts'
import type { StockCssDecision } from './plugins/types.ts'

function ensurePluginsPageFallbackStyles(): void {
  if (document.getElementById('fl-plugins-rescue-css')) return
  const style = document.createElement('style')
  style.id = 'fl-plugins-rescue-css'
  style.textContent = `
    [data-plugins-page] { font-family: system-ui, -apple-system, sans-serif; color: #18181b; background: #fff; min-height: 100dvh; }
    [data-plugins-page] .fl-page { padding: 24px; max-width: 960px; margin: 0 auto; }
    [data-plugins-page] .fl-card { border: 1px solid #d4d4d8; border-radius: 8px; padding: 14px; margin-bottom: 12px; }
    [data-plugins-page] .fl-btn { padding: 6px 12px; border: 1px solid #a1a1aa; border-radius: 6px; background: #f4f4f5; cursor: pointer; }
  `
  document.head.appendChild(style)
}

async function loadStockCss(decision: StockCssDecision): Promise<void> {
  const loads: Array<Promise<unknown>> = []
  if (decision.fonts) {
    loads.push(
      import('@fontsource-variable/inter/opsz.css'),
      import('@fontsource-variable/jetbrains-mono'),
    )
  }
  if (decision.app) {
    loads.push(import('./styles/index.scss'))
  } else {
    ensurePluginsPageFallbackStyles()
  }
  if (decision.markdown) {
    loads.push(import('markora-extension-components/styles.css'))
  }
  await Promise.all(loads)
}

async function start() {
  const language = startLanguage()
  // Ask who is signed in while the code and styles load, so the first render already knows.
  const bootSession = prefetchSession()
  // Zero-plugin fast path: skip IndexedDB entirely when no active plugins exist and not in safe mode.
  // Keep account verification links and new credentials outside plugin hooks.
  if (location.pathname === withBase('/signup') || (!isSafeModeUrl() && !hasActivePluginsFlag())) {
    await loadStockCss({ app: true, fonts: true, markdown: true })
  } else {
    try {
      const { bootActivePlugins } = await import('./plugins/runtime.ts')
      await bootActivePlugins(loadStockCss)
    } catch (err) {
      console.error('Plugin boot failed; falling back to stock assets:', err)
      await loadStockCss({ app: true, fonts: true, markdown: true })
      setPluginHostMeta({ safeMode: true })
    }
  }

  await language
  const boot = await bootSession
  if (boot?.settings) await applyLanguage(boot.settings.language)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* Beside the app, where no plugin layout replaces it and a crash keeps the window's buttons. */}
      <WindowTitleBar />
      <App />
    </StrictMode>,
  )
}

void start()
