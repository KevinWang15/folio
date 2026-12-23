export interface DocumentHeading {
  id: string
  level: number
  text: string
  line: number
}

/**
 * Strips Markdown syntax into clean plain text suitable for search indexing,
 * excerpts, and word counting.
 */
export function markdownText(source: string): string {
  if (!source) return ''
  return source
    .replace(/```[^\n]*\n([\s\S]*?)```/g, ' $1 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gim, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/^\|?[-:\s|]+\|?$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Counts words across both Latin words and CJK characters. */
export function countWords(markdown: string): number {
  const text = markdownText(markdown)
  if (!text) return 0
  const cjk = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0
  const nonCjk = text
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  return cjk + nonCjk
}

/** Extracts ATX headings outside fenced code blocks for TOC & search boosting. */
export function extractHeadings(markdown: string): DocumentHeading[] {
  const headings: DocumentHeading[] = []
  const lines = markdown.split(/\r?\n/)
  let inFence = false
  const seenSlugs = new Map<string, number>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!match) continue
    const level = match[1].length
    const text = markdownText(match[2])
    if (!text) continue
    const base = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-') || `section-${i + 1}`
    const count = seenSlugs.get(base) ?? 0
    seenSlugs.set(base, count + 1)
    const id = count === 0 ? base : `${base}-${count + 1}`
    headings.push({ id, level, text, line: i + 1 })
  }
  return headings
}
