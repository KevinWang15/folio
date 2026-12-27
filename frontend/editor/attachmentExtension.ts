import {
  closeHistory,
  createAtomView,
  defineMarkdownEditorExtension,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type AtomViewContext,
  type EditorView,
  type Node as ProseMirrorNode,
  type NodeSpec,
} from 'markora/extension-api'
import {
  ATTACHMENT_FILENAME_MAX,
  attachmentIdFromPath,
  attachmentUrl,
  formatAttachmentSize,
  isPlayableVideoAttachment,
  type AttachmentMetadata,
} from '#shared/attachments.ts'

const NODE_NAME = 'attachment'
const UPGRADE_PLUGIN_KEY = new PluginKey('folioAttachmentUpgrade')
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface AttachmentExtensionOptions {
  /** Render browser-playable video attachments (MP4, WebM, Ogg, MOV) with an inline HTML5 player. Defaults to true. */
  allowVideoPlayer?: boolean
  /** Turns a stored canonical attachment path (`/api/attachments/<uuid>`) into a navigable href (e.g. with basePath & shareToken). */
  resolveHref?: (canonicalUrl: string) => string
  /** Turns a stored canonical attachment path into a forced-download href (`?download=1`). */
  resolveDownloadHref?: (canonicalUrl: string) => string
  /** Optional synchronous metadata lookup for immediate type/size badges. */
  getCachedMeta?: (id: string) => AttachmentMetadata | undefined
  /** Optional asynchronous metadata loader (`GET /api/attachments/:id/meta`). */
  loadMeta?: (id: string) => Promise<AttachmentMetadata | null>
  /** Optional URL-to-ID extractor supporting app base paths in the browser. */
  extractAttachmentId?: (href: string) => string | null
}

type FileCategory = 'html' | 'pdf' | 'text' | 'code' | 'image' | 'media' | 'archive' | 'office' | 'file'

const HTML_EXTS = new Set(['html', 'htm', 'xhtml'])
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'css', 'scss', 'json', 'jsonl', 'jsonc',
  'xml', 'yaml', 'yml', 'toml', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp',
  'cs', 'php', 'sh', 'bash', 'zsh', 'sql', 'diff', 'patch',
])
const TEXT_EXTS = new Set(['txt', 'text', 'md', 'markdown', 'log', 'csv', 'tsv', 'ini', 'conf', 'cfg', 'env', 'properties', 'rtf'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp', 'tif', 'tiff'])
const MEDIA_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv', 'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'])
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'whl'])
const OFFICE_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'epub'])

function extensionOf(name: string): string {
  const trimmed = name.trim()
  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0 || dot === trimmed.length - 1) return ''
  const ext = trimmed.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : ''
}

export function classifyAttachmentFile(mimeType: string | undefined, filename: string): { category: FileCategory; badge: string } {
  const mime = (mimeType ?? '').split(';', 1)[0].trim().toLowerCase()
  const ext = extensionOf(filename)

  if (mime === 'text/html' || mime === 'application/xhtml+xml' || HTML_EXTS.has(ext)) {
    return { category: 'html', badge: 'HTML' }
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return { category: 'pdf', badge: 'PDF' }
  }
  if (mime === 'image/svg+xml' || ext === 'svg') {
    return { category: 'image', badge: 'SVG' }
  }
  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) {
    return { category: 'image', badge: ext ? ext.toUpperCase() : 'IMG' }
  }
  if (mime.startsWith('video/') || mime.startsWith('audio/') || MEDIA_EXTS.has(ext)) {
    return { category: 'media', badge: ext ? ext.toUpperCase() : (mime.startsWith('video/') ? 'VIDEO' : 'AUDIO') }
  }
  if (ARCHIVE_EXTS.has(ext) || mime === 'application/zip' || mime === 'application/gzip' || mime === 'application/x-tar') {
    return { category: 'archive', badge: ext ? ext.toUpperCase() : 'ZIP' }
  }
  if (OFFICE_EXTS.has(ext) || mime.includes('officedocument') || mime === 'application/msword' || mime === 'application/vnd.ms-excel' || mime === 'application/vnd.ms-powerpoint') {
    return { category: 'office', badge: ext ? ext.toUpperCase() : 'DOC' }
  }
  if (CODE_EXTS.has(ext) || mime === 'application/json' || mime === 'text/javascript' || mime === 'application/javascript' || mime === 'text/css' || mime === 'application/xml' || mime === 'text/xml' || mime === 'text/yaml' || mime === 'application/toml') {
    const label = ext ? ext.toUpperCase() : mime.split('/')[1]?.toUpperCase() ?? 'CODE'
    return { category: 'code', badge: label.slice(0, 6) }
  }
  if (TEXT_EXTS.has(ext) || mime.startsWith('text/')) {
    return { category: 'text', badge: ext ? ext.toUpperCase() : 'TXT' }
  }
  return { category: 'file', badge: ext ? ext.toUpperCase().slice(0, 6) : '' }
}

function normalizeDisplayName(raw: unknown, fallback = 'Attachment'): string {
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

function defaultExtractAttachmentId(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  const withoutQuery = trimmed.split(/[?#]/, 1)[0]
  return attachmentIdFromPath(withoutQuery)
}

type AttachmentIconName = FileCategory | 'external' | 'download' | 'rename' | 'remove'

function createSvgIcon(doc: Document, name: AttachmentIconName, size: number, className: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', className)

  const add = (tag: string, attrs: Record<string, string>) => {
    const el = doc.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    svg.append(el)
  }

  switch (name) {
    case 'external':
      add('path', { d: 'M15 3h6v6' })
      add('path', { d: 'M10 14 21 3' })
      add('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' })
      break
    case 'download':
      add('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' })
      add('polyline', { points: '7 10 12 15 17 10' })
      add('line', { x1: '12', x2: '12', y1: '15', y2: '3' })
      break
    case 'rename':
      add('path', { d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' })
      add('path', { d: 'm15 5 4 4' })
      break
    case 'remove':
      add('path', { d: 'M18 6 6 18' })
      add('path', { d: 'm6 6 12 12' })
      break
    case 'html':
      add('circle', { cx: '12', cy: '12', r: '10' })
      add('path', { d: 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20' })
      add('path', { d: 'M2 12h20' })
      break
    case 'code':
      add('path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' })
      add('path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' })
      add('path', { d: 'm10 13-2 2 2 2' })
      add('path', { d: 'm14 17 2-2-2-2' })
      break
    case 'pdf':
    case 'text':
    case 'office':
      add('path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' })
      add('path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' })
      add('path', { d: 'M10 9H8' })
      add('path', { d: 'M16 13H8' })
      add('path', { d: 'M16 17H8' })
      break
    case 'image':
      add('rect', { width: '18', height: '18', x: '3', y: '3', rx: '2', ry: '2' })
      add('circle', { cx: '9', cy: '9', r: '2' })
      add('path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' })
      break
    case 'media':
      add('rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' })
      add('polygon', { points: '10 8 16 12 10 16 10 8' })
      break
    case 'archive':
      add('rect', { width: '20', height: '5', x: '2', y: '3', rx: '1' })
      add('path', { d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8' })
      add('path', { d: 'M10 12h4' })
      break
    default:
      add('path', { d: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48' })
      break
  }
  return svg
}

/**
 * Markora extension (`@folio/attachments`, Extension API 1.5.0) implementing first-class file
 * attachments and inline HTML5 video playback inside Markdown:
 *
 * - Markdown stays standard `[Display Name](/api/attachments/<uuid>)`, keeping search indexing,
 *   exports, Yjs sync, and source view 100% compatible.
 * - Automatically promotes attachment links inserted by Markora's `resources.assets` drag-drop /
 *   paste / upload pipeline into atomic `attachment` nodes in the same transaction.
 * - Renders file-type chips with name, type/size badge from `/meta`, direct open-in-new-tab
 *   (including sandboxed interactive HTML & inline PDF), inline HTML5 `<video>` players for
 *   playable videos, and Rename / Open / Remove controls in editable views.
 */
export function createFolioAttachmentExtension(options: AttachmentExtensionOptions = {}) {
  const {
    allowVideoPlayer = true,
    resolveHref = url => url,
    resolveDownloadHref,
    getCachedMeta,
    loadMeta,
    extractAttachmentId = defaultExtractAttachmentId,
  } = options

  const RESERVED_TRANSPORT_PARAMS = new Set(['shareToken', 'sharePassword', 'shareRef', 'download'])

  const canonicalUrlOf = (href: string | null | undefined): string | null => {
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

  const downloadHrefOf = (canonicalUrl: string): string => {
    if (resolveDownloadHref) return resolveDownloadHref(canonicalUrl)
    const resolved = resolveHref(canonicalUrl)
    const hashIdx = resolved.indexOf('#')
    const base = hashIdx >= 0 ? resolved.slice(0, hashIdx) : resolved
    const hash = hashIdx >= 0 ? resolved.slice(hashIdx) : ''
    return `${base}${base.includes('?') ? '&' : '?'}download=1${hash}`
  }

  const nodeSpec: NodeSpec = {
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    attrs: {
      url: {},
      name: {},
    },
    leafText: node => String(node.attrs.name ?? 'Attachment'),
    toDOM: node => {
      const url = String(node.attrs.url ?? '')
      const name = String(node.attrs.name ?? 'Attachment')
      return [
        'a',
        {
          'data-mdw-attachment': 'true',
          'data-attachment-url': url,
          'data-attachment-name': name,
          href: resolveHref(url),
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        name,
      ]
    },
    parseDOM: [
      {
        tag: 'a[data-mdw-attachment]',
        priority: 60,
        getAttrs: dom => {
          if (typeof dom === 'string') return false
          const rawUrl = dom.getAttribute('data-attachment-url') ?? dom.getAttribute('href')
          const url = canonicalUrlOf(rawUrl)
          if (!url) return false
          const name = normalizeDisplayName(dom.getAttribute('data-attachment-name') ?? dom.textContent)
          return { url, name }
        },
      },
      {
        tag: 'a[href]',
        priority: 55,
        getAttrs: dom => {
          if (typeof dom === 'string') return false
          if (dom.querySelector('img')) return false
          const url = canonicalUrlOf(dom.getAttribute('href'))
          if (!url) return false
          const name = normalizeDisplayName(dom.textContent)
          return { url, name }
        },
      },
    ],
  }

  function findAttachment(state: EditorView['state'], position?: number): { node: ProseMirrorNode; pos: number } | null {
    const target = position ?? (state.selection instanceof NodeSelection ? state.selection.from : undefined)
    if (target === undefined || !Number.isInteger(target) || target < 0 || target >= state.doc.content.size) {
      return null
    }
    const node = state.doc.nodeAt(target)
    return node?.type.name === NODE_NAME ? { node, pos: target } : null
  }

  return defineMarkdownEditorExtension({
    name: '@folio/attachments',
    version: '1.0.0',
    compatibility: { markora: '^0.1.2', extensionApi: '^1.5.0' },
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
    createRuntime({ schema, getState, runCommand }) {
      const attachmentType = schema.nodes[NODE_NAME]
      const linkMarkType = schema.marks.link

      const commands = {
        insertAttachment(input: { url: string; name?: string }): boolean {
          const url = canonicalUrlOf(input.url)
          if (!url) return false
          const name = normalizeDisplayName(input.name)
          return runCommand((state, dispatch, view) => {
            if (!view?.editable || view.composing) return false
            const node = attachmentType.create({ url, name })
            const tr = state.tr.replaceSelectionWith(node, false)
            if (!tr.docChanged) return false
            dispatch?.(closeHistory(tr.scrollIntoView()))
            return true
          })
        },

        renameAttachment(name: string, position?: number): boolean {
          const trimmed = name.replace(/\s*\r?\n\s*/g, ' ').trim()
          if (!trimmed) return false
          const normalized = normalizeDisplayName(trimmed)
          return runCommand((state, dispatch, view) => {
            if (!view?.editable || view.composing) return false
            const target = findAttachment(state, position)
            if (!target || target.node.attrs.name === normalized) return false
            const tr = state.tr.setNodeMarkup(target.pos, undefined, {
              ...target.node.attrs,
              name: normalized,
            })
            dispatch?.(closeHistory(tr))
            return true
          })
        },

        removeAttachment(position?: number): boolean {
          return runCommand((state, dispatch, view) => {
            if (!view?.editable || view.composing) return false
            const target = findAttachment(state, position)
            if (!target) return false
            const tr = state.tr.delete(target.pos, target.pos + target.node.nodeSize)
            dispatch?.(closeHistory(tr.scrollIntoView()))
            return true
          })
        },
      }

      const stateQueries = {
        getSelected(): { url: string; name: string; position: number } | null {
          const target = findAttachment(getState())
          if (!target) return null
          return {
            url: String(target.node.attrs.url ?? ''),
            name: String(target.node.attrs.name ?? 'Attachment'),
            position: target.pos,
          }
        },
      }

      const upgradeLinksPlugin = new Plugin({
        key: UPGRADE_PLUGIN_KEY,
        appendTransaction(transactions, _oldState, newState) {
          if (!linkMarkType || !transactions.some(tr => tr.docChanged)) return null
          const replacements: Array<{ from: number; to: number; url: string; name: string; marks: ProseMirrorNode['marks'] }> = []

          newState.doc.descendants((parent, parentPos) => {
            if (!parent.isTextblock) return true
            if (!parent.type.contentMatch.matchType(attachmentType) && !parent.type.spec.content?.includes('inline')) {
              return false
            }

            let runStart = -1
            let runEnd = -1
            let runUrl: string | null = null
            let runMarks: ProseMirrorNode['marks'] = []
            const runParts: string[] = []

            const flush = () => {
              if (runUrl !== null && runStart >= 0 && runEnd > runStart) {
                replacements.push({
                  from: runStart,
                  to: runEnd,
                  url: runUrl,
                  name: normalizeDisplayName(runParts.join('')),
                  marks: runMarks,
                })
              }
              runStart = -1
              runEnd = -1
              runUrl = null
              runMarks = []
              runParts.length = 0
            }

            let offset = parentPos + 1
            parent.forEach(child => {
              const childFrom = offset
              const childTo = offset + child.nodeSize
              offset = childTo

              if (!child.isText) {
                flush()
                return
              }
              const linkMark = child.marks.find(mark => mark.type === linkMarkType)
              const canonical = canonicalUrlOf(linkMark?.attrs.href as string | undefined)
              if (!canonical) {
                flush()
                return
              }
              const otherMarks = child.marks.filter(mark => mark.type !== linkMarkType && parent.type.allowsMarkType(mark.type))
              if (runUrl === canonical && runEnd === childFrom) {
                runEnd = childTo
                runParts.push(child.text ?? '')
              } else {
                flush()
                runStart = childFrom
                runEnd = childTo
                runUrl = canonical
                runMarks = otherMarks
                runParts.push(child.text ?? '')
              }
            })
            flush()
            return false
          })

          if (replacements.length === 0) return null

          const tr = newState.tr
          const wasCollapsedAt = newState.selection.empty ? newState.selection.from : null
          let caretAfterPos: number | null = null

          for (let i = replacements.length - 1; i >= 0; i -= 1) {
            const item = replacements[i]
            const node = attachmentType.create({ url: item.url, name: item.name }, null, item.marks)
            tr.replaceWith(item.from, item.to, node)
            if (wasCollapsedAt !== null && wasCollapsedAt >= item.from && wasCollapsedAt <= item.to) {
              caretAfterPos = item.from + node.nodeSize
            }
          }

          if (caretAfterPos !== null) {
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(caretAfterPos, tr.doc.content.size))))
          }
          if (transactions.every(t => t.getMeta('addToHistory') === false)) {
            tr.setMeta('addToHistory', false)
          }
          return tr
        },
      })

      const VIDEO_INTERACTIVE_EVENTS = new Set([
        'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
        'touchstart', 'touchend', 'keydown', 'keyup', 'contextmenu', 'input', 'change',
      ])

      const createAttachmentNodeView = (
        initialNode: ProseMirrorNode,
        view: EditorView,
        getPos: () => number | undefined,
      ) => {
        let renaming = false
        let renameInput: HTMLInputElement | null = null
        let cachedMeta: AttachmentMetadata | null = null
        let fetchedId: string | null = null
        let atomRef: ReturnType<typeof createAtomView> | null = null
        let videoStage: HTMLSpanElement | null = null
        let videoEl: HTMLVideoElement | null = null
        let videoBar: HTMLSpanElement | null = null
        let videoHref: string | null = null
        let videoError = false

        const releaseVideo = () => {
          if (videoEl) {
            try {
              videoEl.pause()
              videoEl.removeAttribute('src')
              videoEl.load()
            } catch {
              // Ignore teardown issues on detached documents
            }
          }
          videoStage = null
          videoEl = null
          videoBar = null
          videoHref = null
          videoError = false
        }

        const openInNewTab = (ctx: AtomViewContext) => {
          const href = resolveHref(String(ctx.node.attrs.url ?? ''))
          const win = ctx.view.dom.ownerDocument.defaultView ?? window
          win.open(href, '_blank', 'noopener,noreferrer')
        }

        const commitRename = (ctx: AtomViewContext, rawValue: string) => {
          if (!renaming) return
          renaming = false
          const trimmed = rawValue.replace(/\s*\r?\n\s*/g, ' ').trim()
          const pos = ctx.getPos()
          if (trimmed && pos !== undefined && ctx.view.editable) {
            const current = ctx.view.state.doc.nodeAt(pos)
            if (current && current.type === attachmentType) {
              const nextName = normalizeDisplayName(trimmed)
              if (current.attrs.name !== nextName) {
                const tr = ctx.view.state.tr.setNodeMarkup(pos, undefined, {
                  ...current.attrs,
                  name: nextName,
                })
                ctx.view.dispatch(closeHistory(tr))
              }
            }
          }
          atomRef?.refresh()
          ctx.view.focus()
        }

        const cancelRename = (ctx: AtomViewContext) => {
          if (!renaming) return
          renaming = false
          atomRef?.refresh()
          ctx.view.focus()
        }

        const buildRenameWrap = (ctx: AtomViewContext, doc: Document, category: FileCategory, name: string) => {
          const editWrap = doc.createElement('span')
          editWrap.className = 'fl-attachment-rename'
          editWrap.append(createSvgIcon(doc, category, 14, 'fl-attachment-icon'))

          const input = doc.createElement('input')
          input.type = 'text'
          input.className = 'fl-attachment-rename-input'
          input.value = name
          input.maxLength = ATTACHMENT_FILENAME_MAX
          input.setAttribute('aria-label', 'Rename attachment')
          input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              commitRename(ctx, input.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              cancelRename(ctx)
            }
          })
          input.addEventListener('blur', () => {
            commitRename(ctx, input.value)
          })
          renameInput = input
          editWrap.append(input)
          doc.defaultView?.requestAnimationFrame(() => {
            if (!ctx.signal.aborted && renameInput === input) {
              input.focus()
              input.select()
            }
          })
          return editWrap
        }

        const buildAttachmentLink = (
          ctx: AtomViewContext,
          doc: Document,
          { href, name, category, metaLabel, showExternalIcon }: {
            href: string
            name: string
            category: FileCategory
            metaLabel: string
            showExternalIcon: boolean
          },
        ) => {
          const link = doc.createElement('a')
          link.className = 'fl-attachment-link'
          link.href = href
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          const tooltipParts = [name]
          if (cachedMeta && cachedMeta.filename && cachedMeta.filename !== name) {
            tooltipParts.push(`(${cachedMeta.filename})`)
          }
          if (metaLabel) tooltipParts.push(`— ${metaLabel}`)
          link.title = tooltipParts.join(' ')

          link.append(createSvgIcon(doc, category, 14, 'fl-attachment-icon'))

          const nameSpan = doc.createElement('span')
          nameSpan.className = 'fl-attachment-name'
          nameSpan.textContent = name
          link.append(nameSpan)

          if (metaLabel) {
            const metaSpan = doc.createElement('span')
            metaSpan.className = 'fl-attachment-meta'
            metaSpan.textContent = metaLabel
            link.append(metaSpan)
          }

          if (showExternalIcon) {
            link.append(createSvgIcon(doc, 'external', 12, 'fl-attachment-ext'))
          } else if (ctx.editable) {
            link.addEventListener('click', event => {
              if (event.metaKey || event.ctrlKey) {
                event.preventDefault()
                event.stopPropagation()
                openInNewTab(ctx)
                return
              }
              event.preventDefault()
            })
            link.addEventListener('dblclick', event => {
              event.preventDefault()
              event.stopPropagation()
              renaming = true
              atomRef?.refresh()
            })
          }
          return link
        }

        const appendEditControls = (ctx: AtomViewContext, doc: Document) => {
          const makeAction = (
            icon: 'external' | 'rename' | 'remove',
            label: string,
            variant: 'open' | 'rename' | 'remove',
            onClick: (event: MouseEvent) => void,
          ) => {
            const btn = doc.createElement('button')
            btn.type = 'button'
            btn.className = `fl-attachment-control fl-attachment-control-${variant}`
            btn.setAttribute('aria-label', label)
            btn.title = label
            btn.append(createSvgIcon(doc, icon, 13, 'fl-attachment-control-icon'))
            btn.addEventListener('click', event => {
              event.preventDefault()
              event.stopPropagation()
              onClick(event)
            })
            return btn
          }

          ctx.controls.append(
            makeAction('external', 'Open in new tab', 'open', () => {
              openInNewTab(ctx)
            }),
            makeAction('rename', 'Rename attachment', 'rename', () => {
              renaming = true
              atomRef?.refresh()
            }),
            makeAction('remove', 'Remove attachment', 'remove', () => {
              const pos = ctx.getPos()
              if (pos === undefined || !ctx.view.editable) return
              const current = ctx.view.state.doc.nodeAt(pos)
              if (!current || current.type !== attachmentType) return
              const tr = ctx.view.state.tr.delete(pos, pos + current.nodeSize)
              ctx.view.dispatch(closeHistory(tr.scrollIntoView()))
              ctx.view.focus()
            }),
          )
        }

        const ensureVideoStage = (ctx: AtomViewContext, doc: Document, href: string, name: string) => {
          if (videoStage && videoHref === href) {
            if (videoEl) videoEl.setAttribute('aria-label', name)
            return videoStage
          }
          releaseVideo()
          const stage = doc.createElement('span')
          stage.className = 'fl-video-stage'
          const video = doc.createElement('video')
          video.className = 'fl-video-element'
          video.controls = true
          video.playsInline = true
          video.preload = 'metadata'
          video.src = href
          video.setAttribute('aria-label', name)
          video.addEventListener('error', () => {
            if (ctx.signal.aborted || videoEl !== video || videoError) return
            videoError = true
            atomRef?.refresh()
          })
          stage.append(video)
          videoStage = stage
          videoEl = video
          videoHref = href
          videoError = false
          return stage
        }

        const renderAttachment = (ctx: AtomViewContext) => {
          const doc = ctx.view.dom.ownerDocument
          const url = String(ctx.node.attrs.url ?? '')
          const name = String(ctx.node.attrs.name ?? 'Attachment')
          const id = extractAttachmentId(url)
          if (id) {
            cachedMeta = getCachedMeta?.(id) ?? (cachedMeta?.id === id ? cachedMeta : null)
            if (!cachedMeta && loadMeta && fetchedId !== id) {
              fetchedId = id
              void loadMeta(id).then(loaded => {
                if (!loaded || ctx.signal.aborted) return
                cachedMeta = loaded
                atomRef?.refresh()
              })
            }
          }

          const resolvedFilename = cachedMeta?.filename || name
          const { category, badge } = classifyAttachmentFile(cachedMeta?.mimeType, resolvedFilename)
          const isVideo = allowVideoPlayer && isPlayableVideoAttachment(cachedMeta?.mimeType, resolvedFilename)
          const metaParts: string[] = []
          if (badge) metaParts.push(badge)
          if (cachedMeta) metaParts.push(formatAttachmentSize(cachedMeta.sizeBytes))
          const metaLabel = metaParts.join(' · ')
          const href = resolveHref(url)

          ctx.dom.dataset.attachmentCategory = category
          ctx.dom.dataset.attachmentPlayer = isVideo ? 'video' : 'chip'
          ctx.dom.dataset.attachmentEditable = ctx.editable ? 'true' : 'false'
          ctx.dom.dataset.attachmentRenaming = renaming ? 'true' : 'false'
          ctx.controls.replaceChildren()
          renameInput = null

          if (isVideo) {
            const stage = ensureVideoStage(ctx, doc, href, name)
            if (videoError) {
              const fallback = doc.createElement('span')
              fallback.className = 'fl-video-fallback'
              fallback.append(createSvgIcon(doc, 'media', 18, 'fl-attachment-icon'))
              const msg = doc.createElement('span')
              msg.className = 'fl-video-fallback-text'
              msg.textContent = 'Inline video playback is unavailable in this browser.'
              fallback.append(msg)
              const openLink = doc.createElement('a')
              openLink.className = 'fl-video-fallback-link'
              openLink.href = href
              openLink.target = '_blank'
              openLink.rel = 'noopener noreferrer'
              openLink.textContent = 'Open video'
              fallback.append(openLink)
              stage.replaceChildren(fallback)
              videoEl = null
            }

            if (ctx.content.firstElementChild !== stage) {
              ctx.content.replaceChildren(stage)
            }
            if (!videoBar) {
              videoBar = doc.createElement('span')
              videoBar.className = 'fl-video-bar'
            }
            if (videoBar.parentElement !== ctx.content) {
              ctx.content.append(videoBar)
            }
            videoBar.replaceChildren()

            if (renaming && ctx.editable) {
              videoBar.append(buildRenameWrap(ctx, doc, category, name))
              return
            }

            videoBar.append(buildAttachmentLink(ctx, doc, {
              href,
              name,
              category,
              metaLabel,
              showExternalIcon: false,
            }))

            if (!ctx.editable) {
              const actions = doc.createElement('span')
              actions.className = 'fl-video-actions'

              const downloadLink = doc.createElement('a')
              downloadLink.className = 'fl-attachment-control'
              downloadLink.href = downloadHrefOf(url)
              downloadLink.download = resolvedFilename
              downloadLink.setAttribute('aria-label', 'Download video')
              downloadLink.title = 'Download video'
              downloadLink.append(createSvgIcon(doc, 'download', 13, 'fl-attachment-control-icon'))

              const openLink = doc.createElement('a')
              openLink.className = 'fl-attachment-control'
              openLink.href = href
              openLink.target = '_blank'
              openLink.rel = 'noopener noreferrer'
              openLink.setAttribute('aria-label', 'Open in new tab')
              openLink.title = 'Open in new tab'
              openLink.append(createSvgIcon(doc, 'external', 13, 'fl-attachment-control-icon'))

              actions.append(downloadLink, openLink)
              videoBar.append(actions)
            } else {
              appendEditControls(ctx, doc)
            }
            return
          }

          if (videoStage) releaseVideo()
          ctx.content.replaceChildren()

          if (renaming && ctx.editable) {
            ctx.content.append(buildRenameWrap(ctx, doc, category, name))
            return
          }

          ctx.content.append(buildAttachmentLink(ctx, doc, {
            href,
            name,
            category,
            metaLabel,
            showExternalIcon: !ctx.editable,
          }))

          if (ctx.editable) {
            appendEditControls(ctx, doc)
          }
        }

        const atom = createAtomView(initialNode, view, getPos, {
          display: 'inline',
          tagName: 'span',
          header: false,
          className: 'fl-attachment',
          label: node => `Attachment: ${String(node.attrs.name ?? 'Attachment')}`,
          ownsEvents: (target, ctx, event) => {
            if (renameInput && (target === renameInput || renameInput.contains(target))) {
              return true
            }
            if (videoStage && (target === videoStage || videoStage.contains(target))) {
              return VIDEO_INTERACTIVE_EVENTS.has(event.type)
            }
            if (!ctx.editable) {
              return event.type === 'click' || event.type === 'auxclick' || event.type === 'mousedown' || event.type === 'contextmenu'
            }
            return event.type === 'dblclick'
          },
          render: ctx => {
            renderAttachment(ctx)
            return {
              update: nextCtx => {
                renderAttachment(nextCtx)
                return true
              },
              destroy: () => {
                releaseVideo()
              },
            }
          },
        })

        atomRef = atom
        return atom
      }

      return {
        commands,
        state: stateQueries,
        plugins: [{ id: 'upgrade-links', create: () => upgradeLinksPlugin }],
        nodeViews: [{ id: 'attachment-view', node: NODE_NAME, create: () => createAttachmentNodeView }],
      }
    },
  })
}
