import { resolveRelativePluginPath } from '#shared/plugins.ts'

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'of', 'typeof', 'void', 'delete', 'yield', 'await', 'else', 'do', 'new',
])
const REGEX_PREV_PUNCT = new Set([
  '', '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>',
])

const canStartRegex = (lastToken: string) => REGEX_PREV_PUNCT.has(lastToken) || REGEX_PREV_KEYWORDS.has(lastToken)

export function rewritePluginModuleSpecifiers(
  source: string,
  modulePath: string,
  resolveSpecifier: (specifier: string, fromPath: string) => string | null,
): string {
  const out: string[] = []
  let i = 0
  const len = source.length
  let lastFlush = 0
  let lastToken = ''
  const templateBraceDepths: number[] = []

  const flush = (end: number) => {
    if (end > lastFlush) out.push(source.slice(lastFlush, end))
    lastFlush = end
  }

  const rewriteLiteralAt = (quoteStart: number): number => {
    const quote = source[quoteStart]
    let j = quoteStart + 1
    while (j < len) {
      if (source[j] === '\\') { j += 2; continue }
      if (source[j] === quote) break
      j++
    }
    if (j >= len) return len
    const rawSpec = source.slice(quoteStart + 1, j)
    const replaced = resolveSpecifier(rawSpec, modulePath)
    if (replaced !== null) {
      flush(quoteStart)
      out.push(JSON.stringify(replaced))
      lastFlush = j + 1
    }
    lastToken = 'str'
    return j + 1
  }

  const skipWs = (pos: number): number => {
    let p = pos
    while (p < len) {
      const ch = source[p]
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') p++
      else if (ch === '/' && source[p + 1] === '/') { p += 2; while (p < len && source[p] !== '\n') p++ }
      else if (ch === '/' && source[p + 1] === '*') { p += 2; while (p + 1 < len && !(source[p] === '*' && source[p + 1] === '/')) p++; p = Math.min(len, p + 2) }
      else break
    }
    return p
  }

  const scanTemplateBody = () => {
    while (i < len) {
      const c = source[i]
      if (c === '\\') { i += 2; continue }
      if (c === '`') { i++; lastToken = 'str'; return }
      if (c === '$' && source[i + 1] === '{') { i += 2; templateBraceDepths.push(0); lastToken = '{'; return }
      i++
    }
  }

  const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch)
  const isIdentChar = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9_$]/.test(ch)

  while (i < len) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue }
    if (ch === '/' && source[i + 1] === '/') { i += 2; while (i < len && source[i] !== '\n') i++; continue }
    if (ch === '/' && source[i + 1] === '*') { i += 2; while (i + 1 < len && !(source[i] === '*' && source[i + 1] === '/')) i++; i = Math.min(len, i + 2); continue }
    if (ch === '/' && canStartRegex(lastToken)) {
      i++
      let inClass = false
      while (i < len) {
        const c = source[i]
        if (c === '\\') { i += 2; continue }
        if (c === '[') { inClass = true; i++; continue }
        if (c === ']') { inClass = false; i++; continue }
        if (c === '/' && !inClass) { i++; while (i < len && /[a-z]/i.test(source[i])) i++; break }
        if (c === '\n' || c === '\r') break
        i++
      }
      lastToken = 'regex'
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      i++
      while (i < len) {
        if (source[i] === '\\') { i += 2; continue }
        if (source[i] === quote) { i++; break }
        i++
      }
      lastToken = 'str'
      continue
    }
    if (ch === '`') { i++; scanTemplateBody(); continue }
    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1
      lastToken = '{'
      i++
      continue
    }
    if (ch === '}' && templateBraceDepths.length > 0) {
      const depth = templateBraceDepths[templateBraceDepths.length - 1]
      i++
      if (depth === 0) { templateBraceDepths.pop(); scanTemplateBody() }
      else { templateBraceDepths[templateBraceDepths.length - 1] = depth - 1; lastToken = '}' }
      continue
    }
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < len && isIdentChar(source[i])) i++
      const word = source.slice(start, i)
      if (word === 'from' && lastToken !== '.') {
        const next = skipWs(i)
        if (source[next] === "'" || source[next] === '"') { i = rewriteLiteralAt(next); continue }
      } else if (word === 'import' && lastToken !== '.') {
        const next = skipWs(i)
        if (source[next] === "'" || source[next] === '"') { i = rewriteLiteralAt(next); continue }
        if (source[next] === '(') {
          const argStart = skipWs(next + 1)
          if (source[argStart] === "'" || source[argStart] === '"') { i = rewriteLiteralAt(argStart); continue }
        }
      }
      lastToken = word
      continue
    }
    lastToken = ch
    i++
  }

  flush(len)
  return out.join('')
}

export function rewritePluginCssUrls(
  css: string,
  cssPath: string,
  resolveAssetUrl: (assetPath: string) => string | null,
): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, _quote: string, rawTarget: string) => {
    const trimmed = rawTarget.trim()
    if (!trimmed || /^(?:data:|blob:|https?:|\/\/|#|\/)/i.test(trimmed)) return full
    const [pathOnly, suffix = ''] = trimmed.split(/(?=[?#])/, 2)
    const relativeSpec = pathOnly.startsWith('./') || pathOnly.startsWith('../') ? pathOnly : `./${pathOnly}`
    const resolvedPath = resolveRelativePluginPath(cssPath, relativeSpec)
    if (!resolvedPath) return full
    const url = resolveAssetUrl(resolvedPath)
    return url ? `url("${url}${suffix}")` : full
  })
}

export function collectRelativeModuleImports(source: string, modulePath: string): string[] {
  const deps = new Set<string>()
  rewritePluginModuleSpecifiers(source, modulePath, (specifier, fromPath) => {
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const resolved = resolveRelativePluginPath(fromPath, specifier)
      if (resolved) deps.add(resolved)
    }
    return null
  })
  return [...deps]
}
