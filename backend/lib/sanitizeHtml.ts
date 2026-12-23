/**
 * Strict allowlist-based HTML sanitizer for exported Markdown HTML documents.
 * Strips executable elements, event handlers, inline style attributes, and unsafe URL schemes.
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

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'align']),
  td: new Set(['colspan', 'rowspan', 'align']),
  ol: new Set(['start']),
  code: new Set(['class']),
  pre: new Set(['class']),
  input: new Set([]),
}

function isSafeUrl(raw: string, allowDataImage: boolean): boolean {
  const withoutControls = Array.from(raw)
    .filter(ch => {
      const code = ch.charCodeAt(0)
      return code > 0x20 && code !== 0x7f
    })
    .join('')
  const cleaned = withoutControls
    .replace(/&#x?([0-9a-f]+);?/gi, (_, code: string) => {
      const n = code.toLowerCase().startsWith('x') ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : ''
    })
    .trim()
    .toLowerCase()
  if (!cleaned) return false
  if (cleaned.startsWith('#') || (cleaned.startsWith('/') && !cleaned.startsWith('//'))) return true
  if (cleaned.startsWith('http://') || cleaned.startsWith('https://') || cleaned.startsWith('mailto:')) return true
  if (allowDataImage && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(cleaned)) return true
  return false
}

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

export function sanitizeExportHtml(rawHtml: string): string {
  // 1. Remove HTML comments
  let html = rawHtml.replace(/<!--[\s\S]*?-->/g, '')

  // 2. Remove dangerous tags along with their inner content
  for (const tag of BLOCKED_PAIR_TAGS) {
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '')
    html = html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '')
  }

  // 3. Filter remaining tags and attributes against strict allowlist
  html = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*)?\/?>/g, (full, rawTag: string, rawAttrs = '') => {
    const tag = rawTag.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) return ''
    if (full.startsWith('</')) return `</${tag}>`
    const selfClose = full.endsWith('/>') || tag === 'br' || tag === 'hr' || tag === 'img'
    const allowedSet = ALLOWED_ATTRS[tag]
    const cleanAttrs: string[] = []
    if (allowedSet && rawAttrs) {
      for (const match of rawAttrs.matchAll(ATTR_RE)) {
        const name = match[1].toLowerCase()
        if (!allowedSet.has(name) || name.startsWith('on')) continue
        const value = match[2] ?? match[3] ?? match[4] ?? ''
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
    return selfClose ? `<${tag}${attrStr} />` : `<${tag}${attrStr}>`
  })

  return html
}
