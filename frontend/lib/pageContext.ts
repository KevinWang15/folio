import { msg } from '../i18n/messages.ts'
import { useEffect } from 'react'
import { pageContextAttributes, type PageContextAttributes, type PageSource } from '@kevinwang15/byok-ai'

/**
 * Regions of the page that Ask AI can pick with "Add from page" and read with `page__read_element` are
 * marked with byok-ai's attributes. The `page-data` reader gives a region's live data, which the
 * component showing it offers with `usePageData`.
 */
export const PAGE_DATA_READER = 'page-data'

export const pageDataContext = (description: string, key: string): PageContextAttributes =>
  pageContextAttributes(description, { reader: PAGE_DATA_READER, args: key })

type PageDataBuild = () => unknown | Promise<unknown>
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
  if (!build) throw new Error(msg('This part of the page is no longer visible.'))
  const data = await build()
  if (data === null || data === undefined) {
    throw new Error(msg('This part of the page has no data yet.'))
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
