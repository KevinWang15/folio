// What Quill knows about MCP: which of the gateway's tools searches the web, links from a tool's result,
// and simple forms for calling a tool by hand.

/** The gateway's web search tool, by name, or null. */
export const findWebSearch = tools =>
  tools.find(tool => /web.*search|search.*web/i.test(tool.name))?.name
  ?? tools.find(tool => /search/i.test(tool.name) && /web|internet|online/i.test(tool.description))?.name
  ?? null

/** The text parts of an MCP result. */
export const resultText = result =>
  (result?.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n')

// Links come only from what the tool returned, never from the model's words: http(s) addresses with a title
// where the result gives one.
export function linksFrom(result, limit = 6) {
  const links = new Map()
  const add = (href, title) => {
    if (links.size >= limit || typeof href !== 'string' || href.length > 2048) return
    try {
      const url = new URL(href)
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || links.has(url.href)) return
      links.set(url.href, { href: url.href, domain: url.hostname.replace(/^www\./, ''), title: String(title || url.hostname).slice(0, 200) })
    } catch { /* not an address */ }
  }
  const walk = value => {
    if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') {
      add(value.url ?? value.link ?? value.href, value.title ?? value.name)
      Object.values(value).forEach(walk)
    }
  }
  for (const text of resultText(result).split('\n\n')) {
    try { walk(JSON.parse(text)) } catch { for (const href of text.match(/https?:\/\/[^\s)"'<>]+/g) ?? []) add(href) }
  }
  return [...links.values()]
}

/**
 * The fields of a tool's input, when every one is a plain value (text, number, yes/no or a choice), so it
 * can be filled in by hand; null for a tool that needs nested input.
 */
export function simpleFields(schema) {
  const properties = schema?.properties ?? {}
  const required = new Set(schema?.required ?? [])
  const fields = []
  for (const [name, spec] of Object.entries(properties)) {
    const type = Array.isArray(spec.type) ? spec.type.find(t => t !== 'null') : spec.type
    if (Array.isArray(spec.enum)) fields.push({ name, kind: 'choice', options: spec.enum.map(String), required: required.has(name), description: spec.description })
    else if (['string', 'number', 'integer', 'boolean'].includes(type)) fields.push({ name, kind: type, required: required.has(name), description: spec.description })
    else return null
  }
  return fields
}

/** Form values as a tool's input: numbers as numbers, empty optional fields left out. */
export function inputFrom(fields, values) {
  const input = {}
  for (const field of fields) {
    const raw = values[field.name]
    if (field.kind === 'boolean') { if (raw !== undefined) input[field.name] = Boolean(raw); continue }
    if (raw === undefined || raw === '') continue
    input[field.name] = field.kind === 'number' || field.kind === 'integer' ? Number(raw) : raw
  }
  return input
}
