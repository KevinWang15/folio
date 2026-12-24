export interface DocumentHeading {
  id: string
  level: number
  text: string
  line: number
}

function stripInlineMarkdown(source: string): string {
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
    // Preserve intra-word underscores in snake_case identifiers (e.g. `DATABASE_URL`, `yjs_state`)
    .replace(/(\*\*|\*|~~)/g, '')
    .replace(/(?<![\p{L}\p{N}])(__?)(.+?)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/^\|?[-:\s|]+\|?$/gm, ' ')
    .replace(/\|/g, ' ')
}

/**
 * Strips Markdown syntax into clean single-line plain text suitable for search indexing,
 * excerpts, and word counting.
 */
export function markdownText(source: string): string {
  if (!source) return ''
  return stripInlineMarkdown(source).replace(/\s+/g, ' ').trim()
}

/**
 * Strips Markdown syntax while preserving blank-line paragraph boundaries (`\n\n`)
 * so semantic chunking splits cleanly along section and paragraph breaks.
 */
export function markdownParagraphText(source: string): string {
  if (!source) return ''
  return stripInlineMarkdown(source.replace(/\r\n?/g, '\n'))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n\n')
    .map(p => p.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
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
  let fence: { char: '`' | '~'; len: number } | null = null
  const seenSlugs = new Map<string, number>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fence) {
      const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(line)
      if (closeMatch && closeMatch[1]![0] === fence.char && closeMatch[1]!.length >= fence.len) {
        fence = null
      }
      continue
    }
    const openMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (openMatch) {
      const marker = openMatch[1]!
      const ch = marker[0] as '`' | '~'
      // Per CommonMark, backtick info strings cannot contain backticks.
      if (ch === '~' || !line.slice(openMatch[0].length).includes('`')) {
        fence = { char: ch, len: marker.length }
        continue
      }
    }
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

/**
 * Extracts a specific ATX heading section (including its nested subsections) from Markdown
 * using a case-insensitive substring match on heading text. Respects fenced code blocks.
 */
export function extractMarkdownSection(
  markdown: string,
  sectionQuery: string,
): { heading: string; level: number; startLine: number; endLine: number; content: string } | null {
  const needle = sectionQuery.trim().toLowerCase()
  if (!needle || !markdown) return null
  const headings = extractHeadings(markdown)
  if (headings.length === 0) return null

  const exactIdx = headings.findIndex(h => h.text.toLowerCase() === needle)
  const matchIdx = exactIdx >= 0
    ? exactIdx
    : headings.findIndex(h => h.text.toLowerCase().includes(needle))
  if (matchIdx < 0) return null

  const target = headings[matchIdx]!
  const lines = markdown.split(/\r?\n/)
  let endLine = lines.length
  for (let i = matchIdx + 1; i < headings.length; i++) {
    if (headings[i]!.level <= target.level) {
      endLine = headings[i]!.line - 1
      break
    }
  }
  return {
    heading: target.text,
    level: target.level,
    startLine: target.line,
    endLine,
    content: lines.slice(target.line - 1, endLine).join('\n').trim(),
  }
}
