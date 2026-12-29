import { MARKORA_EXTENSION_API_VERSION, type defineMarkdownEditorExtension, type NodeSpec } from 'markora/extension-api'
import { ATTACHMENT_FILENAME_MAX, attachmentIdFromPath, attachmentUrl } from './attachments.ts'

export const NODE_NAME = 'attachment'

/** The Markora and extension API versions Folio's editor extensions are written for. */
export const MARKORA_COMPATIBILITY = { markora: '^0.1.2', extensionApi: MARKORA_EXTENSION_API_VERSION }

export function normalizeDisplayName(raw: unknown, fallback = 'Attachment'): string {
  const cleaned = typeof raw === 'string'
    ? raw.replace(/\s*\r?\n\s*/g, ' ').trim()
    : ''
  if (!cleaned) return fallback
  return cleaned.length > ATTACHMENT_FILENAME_MAX
    ? cleaned.slice(0, ATTACHMENT_FILENAME_MAX)
    : cleaned
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, ch => `\\${ch}`)
}

export function defaultExtractAttachmentId(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  const withoutQuery = trimmed.split(/[?#]/, 1)[0]
  return attachmentIdFromPath(withoutQuery)
}

export function attachmentUrlResolver(extractAttachmentId = defaultExtractAttachmentId) {
  const RESERVED_TRANSPORT_PARAMS = new Set(['shareRef', 'download'])

  return (href: string | null | undefined): string | null => {
    if (!href) return null
    const id = extractAttachmentId(href)
    if (!id) return null
    const base = attachmentUrl(id)
    const trimmed = href.trim()
    const hashIdx = trimmed.indexOf('#')
    const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : ''
    const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
    const qIdx = beforeHash.indexOf('?')
    if (qIdx < 0) return `${base}${hash}`
    const params = new URLSearchParams(beforeHash.slice(qIdx + 1))
    for (const key of RESERVED_TRANSPORT_PARAMS) params.delete(key)
    const qs = params.toString()
    return `${base}${qs ? `?${qs}` : ''}${hash}`
  }

}

export const attachmentNodeSpec: NodeSpec = {
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: {
    url: {},
    name: {},
  },
  leafText: node => String(node.attrs.name ?? 'Attachment'),
}

// Keep the schema and Markdown dialect identical in the browser and the room.
// Only the browser adds DOM parsing, rendering and interactive commands.
export function attachmentDefinition(
  canonicalUrlOf = attachmentUrlResolver(),
  nodeSpec = attachmentNodeSpec,
): Parameters<typeof defineMarkdownEditorExtension>[0] {
  return {
    name: '@folio/attachments',
    version: '1.0.0',
    compatibility: MARKORA_COMPATIBILITY,
    schema: {
      nodes: [{ name: NODE_NAME, spec: nodeSpec }],
    },
    markdown: {
      tokenizerRules: [
        {
          id: 'attachments',
          phase: 'core',
          after: ['@markora/foundation/core/inline'],
          createRule: ({ token }) => state => {
            const attachmentTokenType = token('attachment')
            for (const blockToken of state.tokens) {
              if (blockToken.type !== 'inline' || !blockToken.children || blockToken.children.length === 0) {
                continue
              }
              const children = blockToken.children
              let changed = false
              const next: typeof children = []

              for (let i = 0; i < children.length; i += 1) {
                const current = children[i]
                if (current.type !== 'link_open') {
                  next.push(current)
                  continue
                }
                const canonicalUrl = canonicalUrlOf(current.attrGet('href'))
                if (!canonicalUrl) {
                  next.push(current)
                  continue
                }

                let depth = 1
                let closeIdx = -1
                let hasImage = false
                const nameParts: string[] = []
                for (let j = i + 1; j < children.length; j += 1) {
                  const inner = children[j]
                  if (inner.type === 'link_open') depth += 1
                  else if (inner.type === 'link_close') {
                    depth -= 1
                    if (depth === 0) {
                      closeIdx = j
                      break
                    }
                  } else if (inner.type === 'image') {
                    hasImage = true
                  } else if (inner.type === 'text' || inner.type === 'text_special' || inner.type === 'code_inline') {
                    nameParts.push(inner.content)
                  } else if (inner.type === 'softbreak' || inner.type === 'hardbreak') {
                    nameParts.push(' ')
                  }
                }

                if (closeIdx < 0 || hasImage) {
                  next.push(current)
                  continue
                }

                const attachmentToken = new state.Token(attachmentTokenType, '', 0)
                attachmentToken.attrSet('url', canonicalUrl)
                attachmentToken.attrSet('name', normalizeDisplayName(nameParts.join('')))
                next.push(attachmentToken)
                changed = true
                i = closeIdx
              }

              if (changed) {
                blockToken.children = next
              }
            }
          },
        },
      ],
      parserTokens: {
        attachment: {
          node: NODE_NAME,
          noCloseToken: true,
          getAttrs: tok => ({
            url: canonicalUrlOf(tok.attrGet('url')) ?? '',
            name: normalizeDisplayName(tok.attrGet('name')),
          }),
        },
      },
      serializer: {
        nodes: {
          [NODE_NAME]: (state, node) => {
            const url = String(node.attrs.url ?? '')
            const name = normalizeDisplayName(node.attrs.name)
            state.text(`[${escapeMarkdownLinkText(name)}](${url})`, false)
          },
        },
      },
    },
  }
}
