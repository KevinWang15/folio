import { buildHelpCatalog, resolveHelpImage } from '#shared/help.ts'

// Help (docs/help/), bundled into the Help page's chunk: every page's Markdown, and its images as
// fingerprinted asset URLs.
const MARKER = '/docs/help/'
const relativeTo = (path: string) => path.slice(path.lastIndexOf(MARKER) + MARKER.length)

const pages = import.meta.glob<string>('../../docs/help/**/*.md', { query: '?raw', import: 'default', eager: true })
const images = import.meta.glob<string>('../../docs/help/**/*.{png,jpg,jpeg,webp,gif,svg}', { query: '?url', import: 'default', eager: true })

export const helpCatalog = buildHelpCatalog(Object.fromEntries(Object.entries(pages).map(([path, raw]) => [relativeTo(path), raw])))
export const knownSlugs: ReadonlySet<string> = new Set(helpCatalog.bySlug.keys())

const imageUrls = new Map(Object.entries(images).map(([path, url]) => [relativeTo(path), url]))

/** A page's image (`../images/x.webp` from `plugins/examples.md`) as its bundled URL, or null when there's no such image. */
export function helpImageUrl(src: string, fromSource: string): string | null {
  const path = resolveHelpImage(src, fromSource)
  return path === null ? null : imageUrls.get(path) ?? null
}
