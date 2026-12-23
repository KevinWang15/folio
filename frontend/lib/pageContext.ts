import { useEffect } from 'react'

/**
 * Attributes declaring a page region that the AI assistant can pick via "Add from page"
 * and inspect via `page__read_element`. Plain DOM attributes — zero runtime cost when unused.
 */
export const CONTEXT_ATTRIBUTES = {
  description: 'data-ai-context',
  data: 'data-ai-context-data',
  source: 'data-ai-context-source',
} as const

const { description: DESCRIPTION, data: DATA, source: SOURCE } = CONTEXT_ATTRIBUTES

export interface PageContextAttributes {
  [DESCRIPTION]: string
  [DATA]?: string
  [SOURCE]?: string
}

export type PageSource =
  | { mcp: string; params?: Record<string, unknown> }
  | { reader: string; args?: unknown }
  | { [part: string]: PageSource }
  | readonly PageSource[]
  | string
  | number
  | boolean
  | null

export function pageContext(description: string, source?: PageSource): PageContextAttributes {
  return source === undefined
    ? { [DESCRIPTION]: description }
    : { [DESCRIPTION]: description, [SOURCE]: JSON.stringify(source) }
}

export function pageContextText(description: string, text: string): PageContextAttributes {
  return { [DESCRIPTION]: description, [DATA]: text }
}

export const PAGE_DATA_READER = 'page-data'
const pageDataSource = (key: string): PageSource => ({ reader: PAGE_DATA_READER, args: key })

export const pageDataContext = (description: string, key: string): PageContextAttributes =>
  pageContext(description, pageDataSource(key))

export type PageDataBuild = () => unknown | Promise<unknown>
const offered = new Map<string, PageDataBuild>()

/** Registers a live structured data producer for a mounted UI region under `key`. */
export function usePageData(key: string, build: PageDataBuild): void {
  useEffect(() => {
    offered.set(key, build)
    return () => {
      if (offered.get(key) === build) offered.delete(key)
    }
  }, [key, build])
}

/** Built-in `page-data` reader invoked by the assistant when reading a picked region. */
export async function readPageData(key: unknown): Promise<unknown> {
  const build = typeof key === 'string' ? offered.get(key) : undefined
  if (!build) throw new Error('This part of the page is no longer visible.')
  const data = await build()
  if (data === null || data === undefined) {
    throw new Error('This part of the page has no data yet.')
  }
  return data
}

export function pageKey(...parts: string[]): string {
  let hash = 0x811c9dc5
  for (const char of parts.join('\u0000')) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash.toString(36)
}

export function byName(entries: readonly (readonly [string, PageSource | null])[]): { [name: string]: PageSource } {
  const result: { [name: string]: PageSource } = {}
  for (const [name, source] of entries) {
    if (source === null) continue
    const base = name || 'Untitled'
    let key = base
    for (let n = 2; key in result; n++) key = `${base} (${n})`
    result[key] = source
  }
  return result
}
