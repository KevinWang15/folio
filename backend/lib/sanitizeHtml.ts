/**
 * Strict allowlist-based HTML sanitizer for exported Markdown HTML documents.
 * Uses a real HTML5-aware tag/attribute tokenizer (handling `/`-delimited attributes,
 * quoted values, stray `<`, and numeric character references) to strip executable elements,
 * event handlers, inline style attributes, and unsafe URL schemes.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const BLOCKED_PAIR_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'svg',
  'math',
  'template',
  'noscript',
]

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd',
  'li', 'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp',
  'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'var',
])

const VOID_TAGS = new Set(['br', 'hr', 'img', 'col'])

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'align']),
  td: new Set(['colspan', 'rowspan', 'align']),
  ol: new Set(['start']),
  code: new Set(['class']),
  pre: new Set(['class']),
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&#(x[0-9a-f]+|[0-9]+);?/gi, (_, code: string) => {
      const n = code[0] === 'x' || code[0] === 'X'
        ? Number.parseInt(code.slice(1), 16)
        : Number.parseInt(code, 10)
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
}

function isSafeUrl(raw: string, allowDataImage: boolean): boolean {
  const decoded = decodeHtmlEntities(raw)
  const cleaned = Array.from(decoded)
    .filter(ch => {
      const code = ch.charCodeAt(0)
      return code > 0x20 && code !== 0x7f
    })
    .join('')
    .trim()
    .toLowerCase()
  if (!cleaned) return false
  if (cleaned.startsWith('#') || (cleaned.startsWith('/') && !cleaned.startsWith('//'))) return true
  if (cleaned.startsWith('http://') || cleaned.startsWith('https://') || cleaned.startsWith('mailto:')) return true
  if (allowDataImage && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(cleaned)) return true
  return false
}

function parseAttributes(rawAttrs: string): Array<[string, string]> {
  const attrs: Array<[string, string]> = []
  let i = 0
  const n = rawAttrs.length
  while (i < n) {
    // HTML5 treats whitespace AND `/` as attribute separators
    while (i < n && /[\s/]/.test(rawAttrs[i]!)) i++
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/<>]/.test(rawAttrs[i]!)) i++
    const name = rawAttrs.slice(nameStart, i).toLowerCase()
    if (!name) {
      i++
      continue
    }
    while (i < n && /\s/.test(rawAttrs[i]!)) i++
    let value = ''
    if (i < n && rawAttrs[i] === '=') {
      i++
      while (i < n && /\s/.test(rawAttrs[i]!)) i++
      if (i < n && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i++]!
        const valStart = i
        while (i < n && rawAttrs[i] !== quote) i++
        value = rawAttrs.slice(valStart, i)
        if (i < n && rawAttrs[i] === quote) i++
      } else {
        const valStart = i
        while (i < n && !/[\s/>]/.test(rawAttrs[i]!)) i++
        value = rawAttrs.slice(valStart, i)
      }
    }
    attrs.push([name, value])
  }
  return attrs
}

function findTagClose(html: string, startAfterLt: number): number {
  let quote: string | null = null
  for (let i = startAfterLt; i < html.length; i++) {
    const ch = html[i]!
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  return -1
}

export function sanitizeExportHtml(rawHtml: string): string {
  // 1. Remove HTML comments
  let html = rawHtml.replace(/<!--[\s\S]*?-->/g, '')

  // 2. Remove dangerous tags along with their inner content (including `/`-separated open tags)
  for (const tag of BLOCKED_PAIR_TAGS) {
    html = html.replace(new RegExp(`<${tag}(?=[\\s/>])[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '')
    html = html.replace(new RegExp(`<${tag}(?=[\\s/>])[^>]*>`, 'gi'), '')
  }

  // 3. Tokenize and rebuild every remaining tag strictly from allowlisted tag & attribute names
  let out = ''
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, lt)
    const gt = findTagClose(html, lt + 1)
    if (gt < 0) {
      // Unclosed `<`: escape as literal text
      out += '&lt;'
      i = lt + 1
      continue
    }

    const inside = html.slice(lt + 1, gt)
    const closing = inside.startsWith('/')
    const body = closing ? inside.slice(1).trimStart() : inside
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)(.*)$/s.exec(body)
    if (!nameMatch) {
      out += '&lt;'
      i = lt + 1
      continue
    }

    const tag = nameMatch[1]!.toLowerCase()
    const rest = nameMatch[2] ?? ''
    // A valid tag name must end at end-of-tag, whitespace, or `/`
    if (rest.length > 0 && !/^[\s/]/.test(rest)) {
      out += '&lt;'
      i = lt + 1
      continue
    }

    i = gt + 1
    if (!ALLOWED_TAGS.has(tag)) continue
    if (closing) {
      out += `</${tag}>`
      continue
    }

    const selfClose = VOID_TAGS.has(tag) || rest.trimEnd().endsWith('/')
    const allowedSet = ALLOWED_ATTRS[tag]
    const cleanAttrs: string[] = []
    if (allowedSet && rest.trim()) {
      for (const [name, value] of parseAttributes(rest)) {
        if (!allowedSet.has(name) || name.startsWith('on')) continue
        if (name === 'href') {
          if (!isSafeUrl(value, false)) continue
          cleanAttrs.push(`href="${escapeHtml(value)}" rel="noopener noreferrer"`)
          continue
        }
        if (name === 'src') {
          if (!isSafeUrl(value, tag === 'img')) continue
          cleanAttrs.push(`src="${escapeHtml(value)}"`)
          continue
        }
        if (name === 'class') {
          const safeClass = value.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim()
          if (safeClass) cleanAttrs.push(`class="${escapeHtml(safeClass)}"`)
          continue
        }
        cleanAttrs.push(`${name}="${escapeHtml(value)}"`)
      }
    }
    const attrStr = cleanAttrs.length > 0 ? ` ${cleanAttrs.join(' ')}` : ''
    out += selfClose ? `<${tag}${attrStr} />` : `<${tag}${attrStr}>`
  }

  return out
}
