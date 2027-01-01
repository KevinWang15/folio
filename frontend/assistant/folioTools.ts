import { msg } from '../i18n/messages.ts'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import {
  DOCS_PATH,
  docCommentsPath,
  docPath,
  docVersionDiffPath,
  docVersionPath,
  docVersionsPath,
  type CommentThreadView,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentTreeNode,
  type DocumentVersionDetail,
  type DocumentVersionSummary,
  type VersionDiffResponse,
} from '#shared/documents.ts'
import {
  DIFF_DOCUMENT_VERSIONS,
  GET_DOCUMENT_VERSION,
  GET_SPACE_TREE,
  LIST_DOCUMENT_COMMENTS,
  LIST_DOCUMENT_VERSIONS,
  LIST_DOCUMENTS,
  LIST_SPACES,
  READ_DOCUMENT,
  SEARCH_DOCUMENTS,
} from '#shared/askSpec.ts'
import { extractHeadings, extractMarkdownSection } from '#shared/markdown.ts'
import { docPage, spacePage } from '#shared/pages.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { SPACES_PATH, spaceTreePath, type SpaceSummary } from '#shared/spaces.ts'
import { applyPatch, excerpt, PATCH_MAX } from '#shared/textPatch.ts'
import { api, errorMessage } from '../api.ts'
import type { ActiveDocument } from '../workspace/activeDocument.ts'
import type { UserSettings } from '#shared/settings.ts'
import type { PageTool, PageTools } from './config.ts'

/** What a tool returns when it fails; the model reads `error`. */
const failed = (err: unknown) => ({ ok: false, error: errorMessage(err, 'Request failed') }) as const

/** Read-only workspace tools shared between Ask AI and plugins' `ctx.ai`, in the words of shared/askSpec.ts. */
export function createFolioReadTools(
  loadTree?: (spaceId: string) => Promise<DocumentTreeNode[]>,
): ToolSet {
  const fetchTree = loadTree ?? (async (spaceId: string) => (await api<{ tree: DocumentTreeNode[] }>(spaceTreePath(spaceId))).tree)
  return {
    [SEARCH_DOCUMENTS.name]: tool({
      description: SEARCH_DOCUMENTS.description,
      inputSchema: SEARCH_DOCUMENTS.input,
      execute: async ({ query, type, spaceId, limit = 10 }) => {
        try {
          const res = await api<SearchResults>(searchPath({ q: query, type, spaceId, limit }))
          return {
            semanticEnabled: res.semanticEnabled,
            ...(res.degraded && { degraded: true }),
            total: res.hits.length,
            hits: res.hits.map(h => ({
              kind: h.kind,
              id: h.id,
              ...(h.documentId && { documentId: h.documentId }),
              ...(h.documentTitle && { documentTitle: h.documentTitle }),
              title: h.title,
              url: h.url,
              spaceName: h.spaceName,
              ...(h.headings?.length ? { headings: h.headings } : {}),
              semanticMatch: h.semanticMatch ?? false,
              snippet: h.snippet.map(r => r.text).join(''),
            })),
          }
        } catch (err) {
          return { ...failed(err), hits: [] }
        }
      },
    }),

    [LIST_DOCUMENTS.name]: tool({
      description: LIST_DOCUMENTS.description,
      inputSchema: LIST_DOCUMENTS.input,
      execute: async ({ view = 'recent', limit = 20 }) => {
        try {
          const res = await api<{ documents: DocumentSummary[] }>(`${DOCS_PATH}?view=${view}`)
          return {
            view,
            total: res.documents.length,
            documents: res.documents.slice(0, limit).map(d => ({
              id: d.id,
              url: docPage(d.id),
              title: d.title,
              spaceId: d.spaceId,
              spaceName: d.spaceName,
              ownerName: d.ownerName,
              updatedByName: d.updatedByName,
              updatedAt: d.updatedAt,
              wordCount: d.wordCount,
              excerpt: d.excerpt,
            })),
          }
        } catch (err) {
          return { ...failed(err), documents: [] }
        }
      },
    }),

    [READ_DOCUMENT.name]: tool({
      description: READ_DOCUMENT.description,
      inputSchema: READ_DOCUMENT.input,
      execute: async ({ documentId, section, maxChars = 32_000 }) => {
        try {
          const doc = await api<DocumentDetail>(docPath(documentId))
          const headings = extractHeadings(doc.markdown).map(h => h.text)
          const base = {
            id: doc.id,
            url: docPage(doc.id),
            title: doc.title,
            spaceId: doc.spaceId,
            spaceName: doc.spaceName,
            breadcrumbs: doc.breadcrumbs.map(b => b.title),
            ownerName: doc.ownerName,
            updatedAt: doc.updatedAt,
            wordCount: doc.wordCount,
            openCommentCount: doc.openCommentCount,
            versionCount: doc.versionCount,
            headings,
          }
          if (section) {
            const matched = extractMarkdownSection(doc.markdown, section)
            if (matched) {
              const truncated = matched.content.length > maxChars
              return {
                ...base,
                matchedSection: matched.heading,
                totalChars: matched.content.length,
                truncated,
                markdown: truncated ? matched.content.slice(0, maxChars) : matched.content,
              }
            }
            return {
              ...base,
              sectionNotFound: section,
              totalChars: doc.markdown.length,
              truncated: doc.markdown.length > maxChars,
              markdown: doc.markdown.slice(0, maxChars),
            }
          }
          const truncated = doc.markdown.length > maxChars
          return {
            ...base,
            totalChars: doc.markdown.length,
            truncated,
            markdown: truncated ? doc.markdown.slice(0, maxChars) : doc.markdown,
          }
        } catch (err) {
          return failed(err)
        }
      },
    }),

    [LIST_DOCUMENT_COMMENTS.name]: tool({
      description: LIST_DOCUMENT_COMMENTS.description,
      inputSchema: LIST_DOCUMENT_COMMENTS.input,
      execute: async ({ documentId }) => {
        try {
          const res = await api<{ threads: CommentThreadView[] }>(docCommentsPath(documentId))
          return {
            documentId,
            url: docPage(documentId),
            threads: res.threads.map(t => ({
              id: t.id,
              status: t.status,
              target: t.target,
              quoteText: t.quoteText,
              createdByName: t.createdByName,
              createdAt: t.createdAt,
              messages: t.messages.map(m => ({
                authorName: m.authorName,
                body: m.body,
                createdAt: m.createdAt,
              })),
            })),
          }
        } catch (err) {
          return { ...failed(err), threads: [] }
        }
      },
    }),

    [LIST_SPACES.name]: tool({
      description: LIST_SPACES.description,
      inputSchema: LIST_SPACES.input,
      execute: async () => {
        try {
          const res = await api<{ spaces: SpaceSummary[] }>(SPACES_PATH)
          return {
            spaces: res.spaces.map(s => ({
              id: s.id,
              url: spacePage(s.id),
              name: s.name,
              kind: s.kind,
              description: s.description,
              orgPath: s.orgPath,
              docCount: s.docCount,
              canCreateDoc: s.canCreateDoc,
            })),
          }
        } catch (err) {
          return { ...failed(err), spaces: [] }
        }
      },
    }),

    [GET_SPACE_TREE.name]: tool({
      description: GET_SPACE_TREE.description,
      inputSchema: GET_SPACE_TREE.input,
      execute: async ({ spaceId }) => {
        try {
          const tree = await fetchTree(spaceId)
          return { spaceId, tree }
        } catch (err) {
          return { ...failed(err), tree: [] }
        }
      },
    }),

    [LIST_DOCUMENT_VERSIONS.name]: tool({
      description: LIST_DOCUMENT_VERSIONS.description,
      inputSchema: LIST_DOCUMENT_VERSIONS.input,
      execute: async ({ documentId }) => {
        try {
          const res = await api<{ versions: DocumentVersionSummary[] }>(docVersionsPath(documentId))
          return {
            versions: res.versions.slice(0, 20).map(v => ({
              id: v.id,
              versionNumber: v.versionNumber,
              label: v.label,
              isNamed: v.isNamed,
              changeSummary: v.changeSummary,
              createdByName: v.createdByName,
              createdAt: v.createdAt,
            })),
          }
        } catch (err) {
          return { ...failed(err), versions: [] }
        }
      },
    }),

    [GET_DOCUMENT_VERSION.name]: tool({
      description: GET_DOCUMENT_VERSION.description,
      inputSchema: GET_DOCUMENT_VERSION.input,
      execute: async ({ documentId, versionId }) => {
        try {
          const ver = await api<DocumentVersionDetail>(docVersionPath(documentId, versionId))
          return {
            id: ver.id,
            versionNumber: ver.versionNumber,
            label: ver.label,
            title: ver.title,
            changeSummary: ver.changeSummary,
            createdByName: ver.createdByName,
            createdAt: ver.createdAt,
            markdown: ver.markdown.slice(0, 32_000),
          }
        } catch (err) {
          return failed(err)
        }
      },
    }),

    [DIFF_DOCUMENT_VERSIONS.name]: tool({
      description: DIFF_DOCUMENT_VERSIONS.description,
      inputSchema: DIFF_DOCUMENT_VERSIONS.input,
      execute: async ({ documentId, from, to }) => {
        try {
          const qs = new URLSearchParams()
          if (from) qs.set('from', from)
          if (to) qs.set('to', to)
          const suffix = qs.toString() ? `?${qs.toString()}` : ''
          return await api<VersionDiffResponse>(`${docVersionDiffPath(documentId)}${suffix}`)
        } catch (err) {
          return failed(err)
        }
      },
    }),
  }
}

const PATCH_INPUT = z
  .object({
    patch: z
      .string()
      .max(PATCH_MAX)
      .describe('*** Begin Patch, then hunks (@@ [heading], " " kept, "-" removed, "+" added), then *** End Patch'),
  })
  .strict()

/**
 * Ask AI's whole tool set, for the workspace and for co-authoring the open document. Tools read the open
 * document through `getActiveDoc` when they run, so their identities and the system prompt stay stable
 * while its title changes, which keeps the model's prompt cache working.
 */
export function createFolioTools({
  updateSettings,
  getActiveDoc,
  navigate,
  refreshSpaces,
  loadTree,
}: {
  updateSettings: (patch: Pick<UserSettings, 'theme'>) => Promise<void>
  getActiveDoc: () => ActiveDocument | null
  navigate: (path: string) => void
  refreshSpaces: () => Promise<SpaceSummary[]>
  loadTree: (spaceId: string) => Promise<DocumentTreeNode[]>
}): PageTools {
  const readTools = createFolioReadTools(loadTree)

  const tools: Record<string, PageTool> = {
    [SEARCH_DOCUMENTS.name]: { label: msg('Search workspace'), tool: readTools[SEARCH_DOCUMENTS.name] },
    [LIST_DOCUMENTS.name]: { label: msg('List documents'), tool: readTools[LIST_DOCUMENTS.name] },
    [READ_DOCUMENT.name]: { label: msg('Read document'), tool: readTools[READ_DOCUMENT.name] },
    [LIST_DOCUMENT_COMMENTS.name]: { label: msg('List comments'), tool: readTools[LIST_DOCUMENT_COMMENTS.name] },
    [LIST_SPACES.name]: { label: msg('List spaces'), tool: readTools[LIST_SPACES.name] },
    [GET_SPACE_TREE.name]: { label: msg('List space pages'), tool: readTools[GET_SPACE_TREE.name] },
    [LIST_DOCUMENT_VERSIONS.name]: { label: msg('List versions'), tool: readTools[LIST_DOCUMENT_VERSIONS.name] },
    [GET_DOCUMENT_VERSION.name]: { label: msg('Read version'), tool: readTools[GET_DOCUMENT_VERSION.name] },
    [DIFF_DOCUMENT_VERSIONS.name]: { label: msg('Diff versions'), tool: readTools[DIFF_DOCUMENT_VERSIONS.name] },

    open_document: {
      label: msg('Open document'),
      edits: true,
      tool: tool({
        description: 'Navigate the Folio app directly to a document or space page.',
        inputSchema: z
          .object({
            path: z.string().min(1).max(300).describe('In-app path such as "/docs/<uuid>", "/spaces/<uuid>", or "/"'),
          })
          .strict(),
        execute: async ({ path }) => {
          if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
            return { ok: false, error: 'Path must be a relative in-app path starting with "/".' }
          }
          navigate(path)
          return { ok: true, path }
        },
      }),
    },

    create_document: {
      label: msg('Create document'),
      edits: true,
      tool: tool({
        description: 'Create a new Markdown document inside a writable space and optionally open it immediately.',
        inputSchema: z
          .object({
            spaceId: z.string().uuid().describe('Target space UUID (use list_spaces to find writable spaces)'),
            parentId: z.string().uuid().nullable().optional(),
            title: z.string().min(1).max(240),
            markdown: z.string().max(200_000).optional(),
            open: z.boolean().optional().describe('Whether to navigate to the newly created document (default true)'),
          })
          .strict(),
        execute: async ({ spaceId, parentId = null, title, markdown = '', open = true }) => {
          try {
            const created = await api<DocumentDetail>(DOCS_PATH, {
              method: 'POST',
              body: { spaceId, parentId, title, markdown },
            })
            await Promise.all([loadTree(spaceId).catch(() => undefined), refreshSpaces().catch(() => undefined)])
            if (open) navigate(docPage(created.id))
            return { ok: true, id: created.id, title: created.title, url: docPage(created.id) }
          } catch (err) {
            return failed(err)
          }
        },
      }),
    },

    set_theme: {
      label: msg('Switch theme'),
      edits: true,
      tool: tool({
        description: 'Switch Folio color theme: light, dark, or system.',
        inputSchema: z.object({ theme: z.enum(['light', 'dark', 'system']) }).strict(),
        execute: async ({ theme }) => {
          await updateSettings({ theme })
          return { ok: true, theme }
        },
      }),
    },

    get_draft: {
      label: msg('Read open draft'),
      tool: tool({
        description:
          'Inspect the document currently open in the Markora editor (if any): its ID, title, space, permissions, and exact Markdown lines to copy verbatim into edit_body or suggest_body_edit patches.',
        inputSchema: z.object({}).strict(),
        execute: async () => {
          const doc = getActiveDoc()
          if (!doc) return { open: false, message: 'No document is currently open in the editor.' }
          return [
            `Document ID: ${doc.documentId}`,
            `Space: ${doc.spaceName}`,
            `Title: ${doc.title}`,
            `Permissions: canWrite=${doc.canWrite}, canSuggest=${doc.canSuggest}`,
            'Markdown body (every line after this one):',
            doc.getMarkdown(),
          ].join('\n')
        },
      }),
    },

    update_draft: {
      label: msg('Update open draft'),
      edits: true,
      tool: tool({
        description:
          'Replace the open document title and/or full Markdown body in the live Markora editor. Use for empty/starter docs or title renames; for targeted edits prefer edit_body or suggest_body_edit.',
        inputSchema: z
          .object({
            title: z.string().min(1).max(240).optional(),
            markdown: z.string().max(500_000).optional(),
          })
          .strict(),
        execute: async ({ title, markdown }) => {
          const doc = getActiveDoc()
          if (!doc) return { ok: false, error: 'No document is currently open.' }
          if (!doc.canWrite) return { ok: false, error: 'You do not have edit permission on the open document.' }
          if (title === undefined && markdown === undefined) {
            return { ok: false, error: 'Provide title and/or markdown.' }
          }
          const changed: string[] = []
          if (title !== undefined) {
            await doc.setTitle(title)
            changed.push('title')
          }
          if (markdown !== undefined) {
            doc.setMarkdown(markdown)
            changed.push('markdown')
          }
          return { ok: true, changed }
        },
      }),
    },

    edit_body: {
      label: msg('Edit document body'),
      edits: true,
      tool: tool({
        description:
          'Apply an atomic apply_patch hunk edit directly to the open Markora document. Unchanged sections stay untouched. Call get_draft first so kept/removed lines match verbatim.',
        inputSchema: PATCH_INPUT,
        execute: async ({ patch }) => patchDraft(getActiveDoc(), patch, false),
      }),
    },

    suggest_body_edit: {
      label: msg('Propose tracked suggestion'),
      edits: true,
      tool: tool({
        description:
          'Apply an atomic apply_patch hunk edit as Markora Tracked Suggestions (inline insertions/deletions highlighted for human review). Prefer this when asked to review, polish, or propose changes.',
        inputSchema: PATCH_INPUT,
        execute: async ({ patch }) => patchDraft(getActiveDoc(), patch, true),
      }),
    },
  }

  return tools
}

/** Applies an apply_patch edit to the open document: directly, or as tracked suggestions. */
function patchDraft(doc: ActiveDocument | null, patch: string, asSuggestion: boolean) {
  if (!doc) return { ok: false, error: 'No document is currently open.' }
  if (!(asSuggestion ? doc.canSuggest : doc.canWrite)) {
    return { ok: false, error: `You do not have ${asSuggestion ? 'suggestion' : 'edit'} permission on the open document.` }
  }
  const before = doc.getMarkdown()
  const patched = applyPatch(before, patch)
  if (!patched.ok) {
    return { ok: false, error: patched.error, draftStart: excerpt(before.split('\n'), 0, 12) }
  }
  if (!doc.applyPatch(patch, asSuggestion)) return { ok: false, error: 'Editor could not apply the patch cleanly.' }
  return { ok: true, hunks: patched.hunks, mode: asSuggestion ? 'tracked-suggestion' : 'direct' }
}
