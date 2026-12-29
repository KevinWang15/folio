import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactRouter from 'react-router'
import { api as request, ApiError, isAbortError } from '../api.ts'
import * as ui from '../ui/index.ts'
import { hostModule } from './host.ts'

/** `@folio/api`: authenticated requests to Folio's API, with Folio's error type. */
const apiModule = { api: request, ApiError, isAbortError } as const

interface PluginModules {
  readonly React: typeof React
  readonly ReactDOM: typeof ReactDOM
  readonly ReactJsxRuntime: typeof ReactJsxRuntime
  readonly ReactRouter: typeof ReactRouter
  readonly api: typeof apiModule
  readonly ui: typeof ui
  readonly host: typeof hostModule
}

declare global {
  interface Window {
    __FOLIO_PLUGIN_MODULES__?: PluginModules
  }
}

const MODULES_GLOBAL = 'window.__FOLIO_PLUGIN_MODULES__'
let moduleUrls: Map<string, string> | null = null

function makeReexportBlob(targetExpr: string, moduleObj: object): string {
  const keys = Object.keys(moduleObj).filter(k => k !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
  const lines = [
    `const mod = ${targetExpr};`,
    'export default mod.default ?? mod;',
    ...keys.map(k => `export const ${k} = mod[${JSON.stringify(k)}];`),
  ]
  return URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/javascript; charset=utf-8' }))
}

export function ensurePluginBridge(): ReadonlyMap<string, string> {
  window.__FOLIO_PLUGIN_MODULES__ ??= { React, ReactDOM, ReactJsxRuntime, ReactRouter, api: apiModule, ui, host: hostModule }
  moduleUrls ??= new Map([
    ['react', makeReexportBlob(`${MODULES_GLOBAL}.React`, React)],
    ['react-dom', makeReexportBlob(`${MODULES_GLOBAL}.ReactDOM`, ReactDOM)],
    ['react/jsx-runtime', makeReexportBlob(`${MODULES_GLOBAL}.ReactJsxRuntime`, ReactJsxRuntime)],
    ['react-router', makeReexportBlob(`${MODULES_GLOBAL}.ReactRouter`, ReactRouter)],
    ['@folio/api', makeReexportBlob(`${MODULES_GLOBAL}.api`, apiModule)],
    ['@folio/ui', makeReexportBlob(`${MODULES_GLOBAL}.ui`, ui)],
    ['@folio/host', makeReexportBlob(`${MODULES_GLOBAL}.host`, hostModule)],
  ])
  return moduleUrls
}
