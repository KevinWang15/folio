import { Lexer, type Token } from 'marked'

/** Keep fenced code, lists and block quotes intact. Only top-level headings and rules start slides. */
export function presentationSlides(markdown: string) {
  const slides: Token[][] = []
  let current: Token[] = []
  for (const block of Lexer.lex(markdown, { gfm: true })) {
    if (block.type === 'space') continue
    if (block.type === 'hr' || (block.type === 'heading' && block.depth <= 2)) {
      if (current.length) slides.push(current)
      current = []
    }
    if (block.type !== 'hr') current.push(block)
  }
  if (current.length || !slides.length) slides.push(current)
  return slides
}

// Split long requests only between Markdown blocks. Never silently trim the source.
export function translationParts(markdown: string, target = 3200) {
  const parts: string[] = []
  let current = ''
  for (const token of Lexer.lex(markdown, { gfm: true })) {
    if (current.trim() && current.length + token.raw.length > target && token.type !== 'space') {
      parts.push(current)
      current = ''
    }
    current += token.raw
  }
  if (current) parts.push(current)
  return parts
}

/** Count actual mention nodes and distinct messages. No directory lookup or visibility expansion. */
export function mentionedPeople(handles: string[], threads: { messages: { mentions: string[] }[] }[]) {
  const people = new Map<string, { handle: string; body: number; messages: number }>()
  const add = (handle: string, source: 'body' | 'messages') => {
    const key = handle.toLowerCase()
    const person = people.get(key) ?? { handle, body: 0, messages: 0 }
    person[source]++
    people.set(key, person)
  }
  for (const handle of handles) add(handle, 'body')
  for (const thread of threads) {
    for (const message of thread.messages) {
      for (const handle of message.mentions) add(handle, 'messages')
    }
  }
  return [...people.values()].sort((a, b) => a.handle.localeCompare(b.handle))
}

// Match against the original text. Lowercasing can change its length and corrupt edit offsets.
export function literalSearch(query: string, caseSensitive: boolean) {
  const escaped = query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
  const pattern = new RegExp(escaped, caseSensitive ? 'gu' : 'giu')
  return (text: string, offset = 0) => {
    if (!query) return []
    return Array.from(text.matchAll(pattern), match => ({
      from: offset + match.index, to: offset + match.index + match[0].length,
    }))
  }
}
