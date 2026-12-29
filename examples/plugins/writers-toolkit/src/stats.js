// Plain-text statistics for a Markdown page. Code blocks don't count as prose.
const WORDS_PER_MINUTE = 230

export function analyze(markdown) {
  const prose = markdown.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ')
  const text = prose
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~]/g, '')
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []
  // Each CJK character reads as a word.
  const cjk = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length
  const wordCount = words.filter(w => !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(w)).length + cjk
  const headings = [...markdown.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gm)].map(m => ({ level: m[1].length, text: m[2] }))
  const sentences = text.split(/(?<=[.!?。！？])\s+/).map(s => s.trim()).filter(Boolean)
  const longSentences = sentences.filter(s => s.split(/\s+/).length > 30)
  const links = [...prose.matchAll(/\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map(m => m[1])
  const tasks = [...markdown.matchAll(/^\s*[-*+]\s+\[( |x|X)\]/gm)]
  return {
    words: wordCount,
    characters: text.replace(/\s/g, '').length,
    minutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
    headings,
    skippedLevels: headings.filter((h, i) => i > 0 && h.level > headings[i - 1].level + 1),
    longSentences,
    links,
    openTasks: tasks.filter(m => m[1] === ' ').length,
    doneTasks: tasks.filter(m => m[1] !== ' ').length,
  }
}

/** A nested Markdown list of the page's headings, skipping the first level-one heading (the title). */
export function contentsList(markdown) {
  const headings = analyze(markdown).headings.filter((h, i) => !(i === 0 && h.level === 1))
  if (headings.length === 0) return ''
  const top = Math.min(...headings.map(h => h.level))
  return headings.map(h => `${'  '.repeat(h.level - top)}- ${h.text}`).join('\n')
}
