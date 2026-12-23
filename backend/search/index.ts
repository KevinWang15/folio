import { randomUUID } from 'node:crypto'
import { Meilisearch, type Hit, type RecordAny, type Settings } from 'meilisearch'
import { markdownParagraphText, markdownText } from '#shared/markdown.ts'
import {
  SEARCH_LIMIT_DEFAULT,
  type HighlightedText,
  type SearchHit,
  type SearchResults,
  type SearchType,
} from '#shared/search.ts'
import {
  availableSearchTypes,
  docSeenParams,
  docSeenWhere,
  globalSearchMeiliFilter,
  spaceSeenParams,
  spaceSeenWhere,
  type SearchAccess,
} from '../access/visibility.ts'
import type { OrgTree } from '../access/tree.ts'
import type { IndexedCommentRecord } from '../comments/repository.ts'
import type { Database } from '../db.ts'
import type { IndexedDocumentRecord } from '../documents/repository.ts'
import type { Embedder } from './embeddings.ts'

class SearchUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Search service is unavailable', { cause })
  }
}

class TaskError extends Error {
  readonly code: string | undefined
  constructor(type: string, status: string, error: { message: string; code: string } | null) {
    super(`Meilisearch ${type} task ${status}: ${error?.message}`)
    this.code = error?.code
  }
}

async function settled(task: {
  waitTask(options?: { timeout?: number }): Promise<{ status: string; type: string; error: { message: string; code: string } | null }>
}) {
  const done = await task.waitTask({ timeout: 30_000 })
  if (done.status !== 'succeeded') throw new TaskError(done.type, done.status, done.error)
}

async function rebuild<T extends RecordAny>(client: Meilisearch, live: string, settings: Settings, documents: readonly T[]) {
  await settled(client.createIndex(live, { primaryKey: 'id' })).catch((error: unknown) => {
    if (!(error instanceof TaskError && error.code === 'index_already_exists')) throw error
  })
  const next = `${live}-next-${randomUUID()}`
  await settled(client.createIndex(next, { primaryKey: 'id' }))
  try {
    const index = client.index<T>(next)
    await settled(index.updateSettings(settings))
    if (documents.length > 0) await settled(index.addDocuments([...documents]))
    await settled(client.swapIndexes([{ indexes: [next, live], rename: false }]))
    await settled(client.deleteIndex(next))
  } catch (error) {
    await settled(client.deleteIndex(next)).catch(() => undefined)
    throw error
  }
}

export interface IndexedSpaceRecord {
  id: string
  name: string
  description: string
  kind: 'wiki' | 'personal'
  orgNodeId: string | null
  ownerId: string | null
  orgPath: string[]
  updatedAt: string
}

export interface IndexedOrgRecord {
  id: string
  name: string
  path: string[]
}

export interface FolioIndexContents {
  documents: readonly IndexedDocumentRecord[]
  spaces: readonly IndexedSpaceRecord[]
  comments: readonly IndexedCommentRecord[]
  orgs: readonly IndexedOrgRecord[]
}

export interface FolioSearch {
  readonly semanticEnabled: boolean
  readonly configured: boolean
  search(query: string, access: SearchAccess, options?: { type?: SearchType; spaceId?: string; limit?: number }): Promise<SearchResults>
  reindexAll(contents: FolioIndexContents): Promise<void>
  putDocuments(docs: readonly IndexedDocumentRecord[]): Promise<void>
  removeDocuments(ids: readonly string[]): Promise<void>
  removeDocumentsForSpace(spaceId: string): Promise<void>
  putSpaces(spaces: readonly IndexedSpaceRecord[]): Promise<void>
  removeSpaces(ids: readonly string[]): Promise<void>
  putComments(comments: readonly IndexedCommentRecord[]): Promise<void>
  removeCommentsForDocument(documentId: string): Promise<void>
  removeCommentsForSpace(spaceId: string): Promise<void>
  putOrgs(orgs: readonly IndexedOrgRecord[]): Promise<void>
  removeOrgs(ids: readonly string[]): Promise<void>
}

interface SearchRecord {
  id: string
  docType: SearchType
  entityId: string
  docId: string | null
  spaceId: string | null
  orgNodeId: string | null
  ownerId: string | null
  trashed: boolean
  title: string
  headings: string[]
  body: string
  authors: string[]
  spaceName?: string
  documentTitle?: string
  orgPath?: string[]
  updatedAt?: string
  /** Single vector or multi-vector chunk array for Meilisearch userProvided embedder. */
  _vectors?: { default: number[] | number[][] | null }
}

const EMBEDDER_NAME = 'default'
const CHUNK_TARGET_CHARS = 1400
const CHUNK_OVERLAP_CHARS = 180
const MAX_DOC_CHUNKS = 8
const MATCH_START = '\u0002'
const MATCH_END = '\u0003'
const CROP_WORDS = 28

const SETTINGS: Settings = {
  searchableAttributes: ['title', 'headings', 'body', 'authors', 'spaceName', 'orgPath'],
  filterableAttributes: ['docType', 'entityId', 'docId', 'spaceId', 'orgNodeId', 'ownerId', 'trashed'],
  sortableAttributes: ['updatedAt'],
  rankingRules: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
}

/**
 * Splits long documents into heading-aware overlapping chunks (up to MAX_DOC_CHUNKS) so
 * cross-language semantic embeddings cover the full document instead of only the first 512 tokens.
 */
export function chunkTextForEmbedding(
  title: string,
  metaPrefix: string,
  body: string,
): string[] {
  const header = [title.trim(), metaPrefix.trim()].filter(Boolean).join('\n')
  const trimmedBody = body.trim()
  if (!trimmedBody) return header ? [header] : []
  if (header.length + trimmedBody.length + 1 <= CHUNK_TARGET_CHARS) {
    return [[header, trimmedBody].filter(Boolean).join('\n')]
  }

  const paragraphs = trimmedBody.split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
  const chunks: string[] = []
  let current = ''

  const flush = () => {
    const text = current.trim()
    if (!text) return
    chunks.push(header ? `${header}\n${text}` : text)
  }

  for (const para of paragraphs) {
    if (chunks.length >= MAX_DOC_CHUNKS) break
    const budget = Math.max(400, CHUNK_TARGET_CHARS - header.length - 2)
    if (para.length > budget) {
      if (current) {
        flush()
        current = ''
      }
      for (let start = 0; start < para.length && chunks.length < MAX_DOC_CHUNKS; start += budget - CHUNK_OVERLAP_CHARS) {
        const piece = para.slice(start, start + budget).trim()
        if (piece) chunks.push(header ? `${header}\n${piece}` : piece)
      }
      continue
    }
    if (current && current.length + para.length + 2 > budget) {
      flush()
      const tail = current.slice(-CHUNK_OVERLAP_CHARS).trim()
      current = tail ? `${tail}\n\n${para}` : para
    } else {
      current = current ? `${current}\n\n${para}` : para
    }
  }
  if (current && chunks.length < MAX_DOC_CHUNKS) flush()
  return chunks.length > 0 ? chunks : [header]
}

function embedChunksOf(record: SearchRecord): string[] {
  const metaParts = [
    record.spaceName ? `Space: ${record.spaceName}` : '',
    record.headings.length > 0 ? `Headings: ${record.headings.slice(0, 12).join(' / ')}` : '',
  ].filter(Boolean)
  return chunkTextForEmbedding(record.title, metaParts.join('\n'), record.body)
}

function toRuns(formatted: string): HighlightedText {
  const words = formatted.replace(
    new RegExp(`([\\p{L}\\p{N}]*)${MATCH_START}([^${MATCH_END}]*)${MATCH_END}([\\p{L}\\p{N}]*)`, 'gu'),
    `${MATCH_START}$1$2$3${MATCH_END}`,
  )
  return words
    .split(new RegExp(`${MATCH_START}|${MATCH_END}`))
    .flatMap((text, index) => (text ? [{ text, match: index % 2 === 1 }] : []))
}

function highlightPlain(text: string, query: string): HighlightedText {
  const needle = query.trim().toLowerCase()
  if (!needle || !text) return text ? [{ text, match: false }] : []
  const lower = text.toLowerCase()
  const idx = lower.indexOf(needle)
  if (idx < 0) return [{ text, match: false }]
  const runs: HighlightedText = []
  if (idx > 0) runs.push({ text: text.slice(0, idx), match: false })
  runs.push({ text: text.slice(idx, idx + needle.length), match: true })
  if (idx + needle.length < text.length) runs.push({ text: text.slice(idx + needle.length), match: false })
  return runs
}

function isWeakSemanticOnlyHit(hit: Hit<SearchRecord>, minSimilarity: number): boolean {
  const details = hit._rankingScoreDetails
  if (!details) return false
  if ('words' in details) return false
  const vectorSort = details.vectorSort as { similarity?: unknown } | undefined
  if (!vectorSort) return false
  return typeof vectorSort.similarity !== 'number' || vectorSort.similarity < minSimilarity
}

function isSemanticOnlyHit(hit: Hit<SearchRecord>): boolean {
  const details = hit._rankingScoreDetails
  if (!details) return false
  return !('words' in details) && 'vectorSort' in details
}

const toDocumentRecord = (d: IndexedDocumentRecord): SearchRecord => ({
  id: `document_${d.id}`,
  docType: 'document',
  entityId: d.id,
  docId: d.id,
  spaceId: d.spaceId,
  orgNodeId: d.orgNodeId,
  ownerId: d.ownerId,
  trashed: d.trashed,
  title: d.title,
  headings: d.headings,
  body: markdownParagraphText(d.markdown).slice(0, 40_000),
  authors: [d.ownerName],
  spaceName: d.spaceName,
  updatedAt: d.updatedAt,
})

const toSpaceRecord = (s: IndexedSpaceRecord): SearchRecord => ({
  id: `space_${s.id}`,
  docType: 'space',
  entityId: s.id,
  docId: null,
  spaceId: s.id,
  orgNodeId: s.orgNodeId,
  ownerId: s.ownerId,
  trashed: false,
  title: s.name,
  headings: [],
  body: s.description,
  authors: [],
  orgPath: s.orgPath,
  updatedAt: s.updatedAt,
})

const toCommentRecord = (c: IndexedCommentRecord): SearchRecord => ({
  id: `comment_${c.id}`,
  docType: 'comment',
  entityId: c.id,
  docId: c.documentId,
  spaceId: c.spaceId,
  orgNodeId: c.orgNodeId,
  ownerId: c.ownerId,
  trashed: c.trashed,
  title: c.documentTitle,
  headings: c.quoteText ? [c.quoteText] : [],
  body: [c.quoteText, ...c.bodies.map(markdownText)].filter(Boolean).join('\n\n'),
  authors: c.authors,
  spaceName: c.spaceName,
  documentTitle: c.documentTitle,
  updatedAt: c.updatedAt,
})

const toOrgRecord = (o: IndexedOrgRecord): SearchRecord => ({
  id: `org_${o.id}`,
  docType: 'org',
  entityId: o.id,
  docId: null,
  spaceId: null,
  orgNodeId: o.id,
  ownerId: null,
  trashed: false,
  title: o.name,
  headings: [],
  body: o.path.join(' / '),
  authors: [],
  orgPath: o.path,
})

export const orgsForIndex = (tree: OrgTree): IndexedOrgRecord[] =>
  tree.all().map(node => ({ id: node.id, name: node.name, path: tree.pathNames(node.id) }))

function hitToSearchHit(hit: Hit<SearchRecord>): SearchHit {
  const formatted = hit._formatted as Partial<SearchRecord> | undefined
  const titleHighlight = toRuns(formatted?.title ?? hit.title)
  const rawSnippet = formatted?.body ?? hit.body ?? ''
  const snippet = toRuns(rawSnippet)
  const url =
    hit.docType === 'document'
      ? `/docs/${hit.entityId}`
      : hit.docType === 'space'
        ? `/spaces/${hit.entityId}`
        : hit.docType === 'comment'
          ? `/docs/${hit.docId ?? ''}?comment=${encodeURIComponent(hit.entityId)}`
          : `/admin/org?node=${encodeURIComponent(hit.entityId)}`

  return {
    kind: hit.docType,
    id: hit.entityId,
    title: hit.title,
    titleHighlight,
    snippet,
    ...(hit.spaceId && { spaceId: hit.spaceId }),
    ...(hit.spaceName && { spaceName: hit.spaceName }),
    ...(hit.docId && { documentId: hit.docId }),
    ...(hit.documentTitle && { documentTitle: hit.documentTitle }),
    ...(hit.orgPath && { orgPath: hit.orgPath }),
    ...(hit.updatedAt && { updatedAt: hit.updatedAt }),
    semanticMatch: isSemanticOnlyHit(hit),
    url,
  }
}

export function createFolioSearch(options: {
  url: string
  apiKey: string
  index: string
  embedder?: Embedder
}): FolioSearch {
  const client = new Meilisearch({ host: options.url, apiKey: options.apiKey })
  const live = options.index
  const embedder = options.embedder
  let activeDimensions: number | null = embedder?.configuredDimensions ?? null
  const index = () => client.index<SearchRecord>(live)

  function settingsFor(dimensions: number | null): Settings {
    if (!embedder || dimensions === null) return SETTINGS
    return {
      ...SETTINGS,
      embedders: {
        [EMBEDDER_NAME]: {
          source: 'userProvided',
          dimensions,
          distribution: embedder.distribution,
        },
      },
    }
  }

  async function attachVectors(records: readonly SearchRecord[]): Promise<{ records: SearchRecord[]; detectedDims: number | null }> {
    if (!embedder || records.length === 0) return { records: [...records], detectedDims: null }
    const perRecordChunks = records.map(embedChunksOf)
    const flatInputs: string[] = []
    const slices: Array<{ start: number; count: number }> = []
    for (const chunks of perRecordChunks) {
      slices.push({ start: flatInputs.length, count: chunks.length })
      flatInputs.push(...chunks)
    }
    const flatVectors = await embedder.embedDocuments(flatInputs)
    let detectedDims: number | null = null
    const enriched = records.map((rec, i) => {
      const { start, count } = slices[i]
      const vecs: number[][] = []
      for (let k = start; k < start + count; k++) {
        const v = flatVectors[k]
        if (v) {
          if (detectedDims === null) detectedDims = v.length
          vecs.push(v)
        }
      }
      const value = vecs.length === 0 ? null : vecs.length === 1 ? vecs[0] : vecs
      return { ...rec, _vectors: { [EMBEDDER_NAME]: value } }
    })
    return { records: enriched, detectedDims }
  }

  async function withVectors(docs: readonly SearchRecord[]): Promise<SearchRecord[]> {
    if (!embedder || activeDimensions === null || docs.length === 0) return [...docs]
    const { records } = await attachVectors(docs)
    return records
  }

  async function hybridParams(text: string) {
    if (!embedder || activeDimensions === null) return undefined
    const vector = await embedder.embedQuery(text)
    if (!vector) return undefined
    return {
      vector,
      hybrid: { embedder: EMBEDDER_NAME, semanticRatio: embedder.semanticRatio },
      showRankingScoreDetails: true as const,
    }
  }

  return {
    get semanticEnabled() {
      return Boolean(embedder && activeDimensions !== null)
    },

    configured: true,

    async search(query, access, opts) {
      const text = query.trim()
      const availableTypes = availableSearchTypes(access)
      const filter = globalSearchMeiliFilter(access, opts?.type, opts?.spaceId)
      if (!text || !filter) {
        return { query: text, semanticEnabled: this.semanticEnabled, availableTypes, hits: [] }
      }
      const limit = opts?.limit ?? SEARCH_LIMIT_DEFAULT
      const hybrid = await hybridParams(text)
      const fetchLimit = hybrid ? Math.min(Math.max(limit * 3, 48), 200) : Math.min(limit * 2, 100)
      const result = await index()
        .search(text, {
          filter,
          limit: fetchLimit,
          attributesToHighlight: ['title', 'headings', 'body', 'spaceName', 'orgPath'],
          highlightPreTag: MATCH_START,
          highlightPostTag: MATCH_END,
          attributesToCrop: ['body'],
          cropLength: CROP_WORDS,
          cropMarker: '…',
          ...hybrid,
        })
        .catch((error: unknown) => {
          throw new SearchUnavailableError(error)
        })

      const filtered = hybrid && embedder
        ? result.hits.filter(hit => !isWeakSemanticOnlyHit(hit, embedder.minSimilarity))
        : result.hits

      return {
        query: text,
        semanticEnabled: Boolean(hybrid),
        availableTypes,
        hits: filtered.slice(0, fetchLimit).map(hitToSearchHit),
      }
    },

    async reindexAll({ documents, spaces, comments, orgs }) {
      const records: SearchRecord[] = [
        ...documents.map(toDocumentRecord),
        ...spaces.map(toSpaceRecord),
        ...comments.map(toCommentRecord),
        ...orgs.map(toOrgRecord),
      ]
      let indexed = records
      let nextDimensions: number | null = null
      if (embedder) {
        if (records.length > 0) {
          const { records: enriched, detectedDims } = await attachVectors(records)
          nextDimensions = detectedDims ?? (await embedder.dimensions())
          if (nextDimensions !== null) indexed = enriched
        } else {
          nextDimensions = await embedder.dimensions()
        }
      }
      await rebuild(client, live, settingsFor(nextDimensions), indexed)
      activeDimensions = nextDimensions
    },

    async putDocuments(docs) {
      if (docs.length === 0) return
      await settled(index().addDocuments(await withVectors(docs.map(toDocumentRecord))))
    },

    async removeDocuments(ids) {
      if (ids.length === 0) return
      await settled(index().deleteDocuments(ids.map(id => `document_${id}`)))
    },

    async removeDocumentsForSpace(spaceId) {
      await settled(index().deleteDocuments({ filter: `docType = "document" AND spaceId = "${spaceId}"` }))
    },

    async putSpaces(spaces) {
      if (spaces.length === 0) return
      await settled(index().addDocuments(await withVectors(spaces.map(toSpaceRecord))))
    },

    async removeSpaces(ids) {
      if (ids.length === 0) return
      await settled(index().deleteDocuments(ids.map(id => `space_${id}`)))
    },

    async putComments(comments) {
      if (comments.length === 0) return
      await settled(index().addDocuments(await withVectors(comments.map(toCommentRecord))))
    },

    async removeCommentsForDocument(documentId) {
      await settled(index().deleteDocuments({ filter: `docType = "comment" AND docId = "${documentId}"` }))
    },

    async removeCommentsForSpace(spaceId) {
      await settled(index().deleteDocuments({ filter: `docType = "comment" AND spaceId = "${spaceId}"` }))
    },

    async putOrgs(orgs) {
      if (orgs.length === 0) return
      await settled(index().addDocuments(await withVectors(orgs.map(toOrgRecord))))
    },

    async removeOrgs(ids) {
      if (ids.length === 0) return
      await settled(index().deleteDocuments(ids.map(id => `org_${id}`)))
    },
  }
}

/**
 * Genuine PostgreSQL ILIKE fallback search used when Meilisearch is unconfigured.
 * Uses the exact same RBAC `docSeenWhere` / `spaceSeenWhere` / `orgIds` visibility rules.
 */
export function createFallbackSearch(db?: Database): FolioSearch {
  return {
    semanticEnabled: false,
    configured: false,
    async search(query, access, opts) {
      const text = query.trim()
      const availableTypes = availableSearchTypes(access)
      if (!text || !db) {
        return { query: text, semanticEnabled: false, availableTypes, hits: [] }
      }
      const limit = opts?.limit ?? SEARCH_LIMIT_DEFAULT
      const escaped = text.replace(/[%_\\]/g, '\\$&')
      const pattern = `%${escaped}%`
      const hits: SearchHit[] = []
      const mixed = !opts?.type
      const docLimit = mixed ? Math.max(4, Math.ceil(limit * 0.6)) : limit
      const commentLimit = mixed ? Math.max(2, Math.ceil(limit * 0.2)) : limit
      const spaceLimit = mixed ? Math.max(2, Math.ceil(limit * 0.15)) : limit

      if ((!opts?.type || opts.type === 'document') && access.allowDocs) {
        const { rows } = await db.query<{
          id: string
          title: string
          markdown: string
          spaceId: string
          spaceName: string
          updatedAt: Date
        }>(
          `SELECT d.id, d.title, d.markdown, d.space_id AS "spaceId", sp.name AS "spaceName", d.updated_at AS "updatedAt"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.trashed_at IS NULL
              AND (d.title ILIKE $1 ESCAPE '\\' OR d.markdown ILIKE $1 ESCAPE '\\')
              AND ($2::uuid IS NULL OR d.space_id = $2)
              AND ${docSeenWhere(3, 'd', 'sp')}
            ORDER BY (d.title ILIKE $1 ESCAPE '\\') DESC, d.updated_at DESC
            LIMIT $${3 + docSeenParams(access.docs).length}`,
          [pattern, opts?.spaceId ?? null, ...docSeenParams(access.docs), docLimit],
        )
        for (const r of rows) {
          const plain = markdownText(r.markdown).slice(0, 200)
          hits.push({
            kind: 'document',
            id: r.id,
            title: r.title,
            titleHighlight: highlightPlain(r.title, text),
            snippet: highlightPlain(plain, text),
            spaceId: r.spaceId,
            spaceName: r.spaceName,
            documentId: r.id,
            updatedAt: r.updatedAt.toISOString(),
            semanticMatch: false,
            url: `/docs/${r.id}`,
          })
        }
      }

      if ((!opts?.type || opts.type === 'comment') && access.allowComments && hits.length < limit) {
        const { rows } = await db.query<{
          id: string
          documentId: string
          documentTitle: string
          spaceId: string
          spaceName: string
          quoteText: string
          body: string
          updatedAt: Date
        }>(
          `SELECT c.id, c.document_id AS "documentId", d.title AS "documentTitle",
                  d.space_id AS "spaceId", sp.name AS "spaceName",
                  c.quote_text AS "quoteText",
                  COALESCE(string_agg(m.body, ' ' ORDER BY m.created_at), '') AS body,
                  c.updated_at AS "updatedAt"
             FROM document_comments c
             JOIN documents d ON d.id = c.document_id AND d.trashed_at IS NULL
             JOIN spaces sp ON sp.id = d.space_id AND sp.archived_at IS NULL
             LEFT JOIN document_comment_messages m ON m.thread_id = c.id
            WHERE ($2::uuid IS NULL OR d.space_id = $2)
              AND ${docSeenWhere(3, 'd', 'sp')}
              AND (
                c.quote_text ILIKE $1 ESCAPE '\\'
                OR EXISTS (
                  SELECT 1 FROM document_comment_messages mm
                   WHERE mm.thread_id = c.id AND mm.body ILIKE $1 ESCAPE '\\'
                )
              )
            GROUP BY c.id, d.id, sp.id
            ORDER BY c.updated_at DESC
            LIMIT $${3 + docSeenParams(access.docs).length}`,
          [pattern, opts?.spaceId ?? null, ...docSeenParams(access.docs), Math.min(commentLimit, limit - hits.length)],
        )
        for (const r of rows) {
          const snippet = [r.quoteText, markdownText(r.body)].filter(Boolean).join(' — ').slice(0, 200)
          hits.push({
            kind: 'comment',
            id: r.id,
            title: r.documentTitle,
            titleHighlight: highlightPlain(r.documentTitle, text),
            snippet: highlightPlain(snippet, text),
            spaceId: r.spaceId,
            spaceName: r.spaceName,
            documentId: r.documentId,
            documentTitle: r.documentTitle,
            updatedAt: r.updatedAt.toISOString(),
            semanticMatch: false,
            url: `/docs/${r.documentId}?comment=${encodeURIComponent(r.id)}`,
          })
        }
      }

      if ((!opts?.type || opts.type === 'space') && !opts?.spaceId && access.allowSpaces && hits.length < limit) {
        const { rows } = await db.query<{
          id: string
          name: string
          description: string
          updatedAt: Date
        }>(
          `SELECT sp.id, sp.name, sp.description, sp.updated_at AS "updatedAt"
             FROM spaces sp
            WHERE sp.archived_at IS NULL
              AND (sp.name ILIKE $1 ESCAPE '\\' OR sp.description ILIKE $1 ESCAPE '\\')
              AND ${spaceSeenWhere(2, 'sp')}
            ORDER BY sp.name ASC
            LIMIT $${2 + spaceSeenParams(access.spaces).length}`,
          [pattern, ...spaceSeenParams(access.spaces), Math.min(spaceLimit, limit - hits.length)],
        )
        for (const r of rows) {
          hits.push({
            kind: 'space',
            id: r.id,
            title: r.name,
            titleHighlight: highlightPlain(r.name, text),
            snippet: highlightPlain(r.description, text),
            spaceId: r.id,
            spaceName: r.name,
            updatedAt: r.updatedAt.toISOString(),
            semanticMatch: false,
            url: `/spaces/${r.id}`,
          })
        }
      }

      if ((!opts?.type || opts.type === 'org') && !opts?.spaceId && access.allowOrgs && access.orgs.length > 0 && hits.length < limit) {
        const { rows } = await db.query<{ id: string; name: string }>(
          `SELECT id, name FROM org_nodes WHERE id = ANY($1::uuid[]) AND name ILIKE $2 ESCAPE '\\' ORDER BY name ASC LIMIT $3`,
          [access.orgs, pattern, limit - hits.length],
        )
        for (const r of rows) {
          hits.push({
            kind: 'org',
            id: r.id,
            title: r.name,
            titleHighlight: highlightPlain(r.name, text),
            snippet: [{ text: r.name, match: false }],
            semanticMatch: false,
            url: `/admin/org?node=${encodeURIComponent(r.id)}`,
          })
        }
      }

      return { query: text, semanticEnabled: false, availableTypes, hits: hits.slice(0, limit) }
    },
    async reindexAll() {},
    async putDocuments() {},
    async removeDocuments() {},
    async removeDocumentsForSpace() {},
    async putSpaces() {},
    async removeSpaces() {},
    async putComments() {},
    async removeCommentsForDocument() {},
    async removeCommentsForSpace() {},
    async putOrgs() {},
    async removeOrgs() {},
  }
}
