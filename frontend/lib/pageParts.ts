import { msg } from '../i18n/messages.ts'
import { byName, CONTEXT_ATTRIBUTES, pageContext, type PageSource } from './pageContext.ts'

export const PAGE_PARTS_READER = 'page-parts'

/** Marks a container element so picking it in Ask AI composes all nested `[data-ai-context]` regions. */
export function pagePartsContext(description: string) {
  return pageContext(description, { reader: PAGE_PARTS_READER })
}

interface ReadContext {
  element: Element
  mcp: (name: string, params?: Record<string, unknown>) => Promise<unknown>
  signal?: AbortSignal
}

type PageReader = (args: unknown, context: ReadContext) => unknown

const DESCRIBED = `[${CONTEXT_ATTRIBUTES.description}]`

function partsOf(element: Element): Element[] {
  return [...element.querySelectorAll(DESCRIBED)].filter(
    part => part.parentElement?.closest(DESCRIBED) === element,
  )
}

/**
 * Composite reader: resolves every directly nested `[data-ai-context]` region inside a container
 * element, returning a keyed map of their live data.
 */
export function pagePartsReader(readers: Readonly<Record<string, PageReader>>): PageReader {
  async function read(source: unknown, context: ReadContext): Promise<unknown> {
    if (Array.isArray(source)) return Promise.all(source.map(part => read(part, context)))
    if (typeof source !== 'object' || source === null) return source
    const record = source as Record<string, unknown>
    if (typeof record.mcp === 'string') {
      return context.mcp(record.mcp, record.params as Record<string, unknown> | undefined)
    }
    if (typeof record.reader === 'string') {
      const reader = record.reader === PAGE_PARTS_READER ? readParts : readers[record.reader]
      if (!reader) throw new Error(msg('No "{reader}" page reader registered.', { reader: record.reader }))
      return reader(record.args, context)
    }
    return Object.fromEntries(
      await Promise.all(
        Object.entries(record).map(async ([name, part]) => [name, await read(part, context)]),
      ),
    )
  }

  async function readParts(_args: unknown, context: ReadContext): Promise<unknown> {
    const entries = await Promise.all(
      partsOf(context.element).map(async part => {
        const description = part.getAttribute(CONTEXT_ATTRIBUTES.description) ?? ''
        const text = part.getAttribute(CONTEXT_ATTRIBUTES.data)
        const source = part.getAttribute(CONTEXT_ATTRIBUTES.source)
        let value: unknown
        try {
          value = text !== null
            ? text
            : source !== null
              ? await read(JSON.parse(source), { ...context, element: part })
              : { description }
        } catch (error) {
          value = { error: error instanceof Error ? error.message : String(error) }
        }
        return [description, value as PageSource] as const
      }),
    )
    return byName(entries)
  }

  return readParts
}
