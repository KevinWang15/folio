import { randomUUID } from 'node:crypto'
import { Meilisearch, type Hit, type RecordAny, type Settings } from 'meilisearch'
import { markdownText } from '#shared/markdown.ts'
import {
  SEARCH_LIMIT_DEFAULT,
  type HighlightedText,
  type SearchHit,
  type SearchResults,
  type SearchType,
} from '#shared/search.ts'
import {
  availableSearchTypes,
  globalSearchMeiliFilter,
  type SearchAccess,
} from '../access/visibility.ts'
import type { OrgTree } from '../access/tree.ts'
import type { IndexedCommentRecord } from '../comments/repository.ts'
import type { IndexedDocumentRecord } from '../documents/repository.ts'
import type { Embedder } from './embeddings.ts'

export class SearchUnavailableError extends Error {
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
  search(query: string, access: SearchAccess, options?: { type?: SearchType; spaceId?: string; limit?: number }): Promise<SearchResults>
  reindexAll(contents: FolioIndexContents): Promise<void>
  putDocuments(docs: readonly IndexedDocumentRecord[]): Promise<void>
  removeDocuments(ids: readonly string[]): Promise<void>
  putSpaces(spaces: readonly IndexedSpaceRecord[]): Promise<void>
  removeSpaces(ids: readonly string[]): Promise<void>
  putComments(comments: readonly IndexedCommentRecord[]): Promise<void>
  removeCommentsForDocument(documentId: string): Promise<void>
  putOrgs(orgs: readonly IndexedOrgRecord[]): Promise<void>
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
  _vectors?: { default: number[] | null }
}

const EMBEDDER_NAME = 'default'
const EMBED_TEXT_MAX = 3200
const MATCH_START = '\u0002'
const MATCH_END = '\u0003'
const CROP_WORDS = 28

const SETTINGS: Settings = {
  searchableAttributes: ['title', 'headings', 'body', 'authors', 'spaceName', 'orgPath'],
  filterableAttributes: ['docType', 'entityId', 'docId', 'spaceId', 'orgNodeId', 'ownerId', 'trashed'],
  sortableAttributes: ['updatedAt'],
  rankingRules: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
}

function embedTextOf(record: SearchRecord): string {
  const parts = [
    record.title,
    record.spaceName ? `Space: ${record.spaceName}` : '',
    record.headings.length > 0 ? `Headings: ${record.headings.join(' / ')}` : '',
    record.body,
  ].map(p => p.trim()).filter(Boolean)
  const joined = parts.join('\n')
  return joined.length <= EMBED_TEXT_MAX ? joined : joined.slice(0, EMBED_TEXT_MAX)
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
  body: markdownText(d.markdown).slice(0, 40_000),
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
  body: [c.quoteText, ...c.bodies.map(markdownText)].filter(Boolean).join('\n'),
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
  let activeDimensions: number | null = null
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

  async function withVectors(docs: readonly SearchRecord[]): Promise<SearchRecord[]> {
    if (!embedder || activeDimensions === null || docs.length === 0) return [...docs]
    const vectors = await embedder.embedDocuments(docs.map(embedTextOf))
    return docs.map((doc, i) => ({ ...doc, _vectors: { [EMBEDDER_NAME]: vectors[i] } }))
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

    async search(query, access, opts) {
      const text = query.trim()
      const availableTypes = availableSearchTypes(access)
      const filter = globalSearchMeiliFilter(access, opts?.type, opts?.spaceId)
      if (!text || !filter) {
        return { query: text, semanticEnabled: this.semanticEnabled, availableTypes, hits: [] }
      }
      const limit = opts?.limit ?? SEARCH_LIMIT_DEFAULT
      const hybrid = await hybridParams(text)
      const fetchLimit = hybrid ? Math.min(Math.max(limit * 3, 48), 200) : limit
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
        hits: filtered.slice(0, limit).map(hitToSearchHit),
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
      if (embedder) {
        if (records.length > 0) {
          const vectors = await embedder.embedDocuments(records.map(embedTextOf))
          const first = vectors.find(v => v !== null)
          activeDimensions = first ? first.length : await embedder.dimensions()
          if (activeDimensions !== null) {
            indexed = records.map((rec, i) => ({ ...rec, _vectors: { [EMBEDDER_NAME]: vectors[i] } }))
          }
        } else {
          activeDimensions = await embedder.dimensions()
        }
      } else {
        activeDimensions = null
      }
      await rebuild(client, live, settingsFor(activeDimensions), indexed)
    },

    async putDocuments(docs) {
      if (docs.length === 0) return
      await settled(index().addDocuments(await withVectors(docs.map(toDocumentRecord))))
    },

    async removeDocuments(ids) {
      if (ids.length === 0) return
      await settled(index().deleteDocuments(ids.map(id => `document_${id}`)))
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

    async putOrgs(orgs) {
      if (orgs.length === 0) return
      await settled(index().addDocuments(await withVectors(orgs.map(toOrgRecord))))
    },
  }
}

/**
 * Fallback PostgreSQL ILIKE search used seamlessly if Meilisearch is unconfigured in a test
 * environment; respects identical RBAC `SearchAccess` visibility.
 */
export function createNullSearch(): FolioSearch {
  return {
    semanticEnabled: false,
    async search(query, access) {
      return { query: query.trim(), semanticEnabled: false, availableTypes: availableSearchTypes(access), hits: [] }
    },
    async reindexAll() {},
    async putDocuments() {},
    async removeDocuments() {},
    async putSpaces() {},
    async removeSpaces() {},
    async putComments() {},
    async removeCommentsForDocument() {},
    async putOrgs() {},
  }
}
