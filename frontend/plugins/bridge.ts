import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactRouter from 'react-router'
import { toast } from 'sonner'
import * as api from '../api.ts'
import { useAskHost } from '../assistant/askHost.ts'
import { withBase } from '../lib/base.ts'
import { useAccent, useTheme } from '../lib/theme.ts'
import { useSession } from '../session/SessionProvider.tsx'
import * as ui from '../ui/index.ts'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'
import { notifyToast, renderHook, useHookValue, usePluginRegistryVersion } from './registry.ts'

let routerNavigate: ((to: string) => void) | null = null

export function setPluginNavigate(fn: ((to: string) => void) | null): void {
  routerNavigate = fn
}

export const hostModules = {
  toast,
  notify: notifyToast,
  confirm: ui.confirm,
  navigate(to: string) {
    if (routerNavigate) routerNavigate(to)
    else window.location.assign(withBase(to))
  },
  getLocation: () => ({ pathname: window.location.pathname, search: window.location.search, hash: window.location.hash }),
  docPath: (id: string) => `/docs/${id}`,
  spacePath: (id: string) => `/spaces/${id}`,
  useSession,
  useWorkspace,
  useAskHost,
  useTheme,
  useAccent,
  renderHook,
  useHookValue,
  usePluginRegistryVersion,
} as const

interface PluginModules {
  readonly React: typeof React
  readonly ReactDOM: typeof ReactDOM
  readonly ReactJsxRuntime: typeof ReactJsxRuntime
  readonly ReactRouter: typeof ReactRouter
  readonly api: typeof api
  readonly ui: typeof ui
  readonly host: typeof hostModules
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
  window.__FOLIO_PLUGIN_MODULES__ ??= { React, ReactDOM, ReactJsxRuntime, ReactRouter, api, ui, host: hostModules }
  moduleUrls ??= new Map([
    ['react', makeReexportBlob(`${MODULES_GLOBAL}.React`, React)],
    ['react-dom', makeReexportBlob(`${MODULES_GLOBAL}.ReactDOM`, ReactDOM)],
    ['react/jsx-runtime', makeReexportBlob(`${MODULES_GLOBAL}.ReactJsxRuntime`, ReactJsxRuntime)],
    ['react-router', makeReexportBlob(`${MODULES_GLOBAL}.ReactRouter`, ReactRouter)],
    ['@folio/api', makeReexportBlob(`${MODULES_GLOBAL}.api`, api)],
    ['@folio/ui', makeReexportBlob(`${MODULES_GLOBAL}.ui`, ui)],
    ['@folio/host', makeReexportBlob(`${MODULES_GLOBAL}.host`, hostModules)],
  ])
  return moduleUrls
}
