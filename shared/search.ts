export const SEARCH_TYPES = ['document', 'space', 'comment', 'org'] as const
export type SearchType = (typeof SEARCH_TYPES)[number]

export const SEARCH_LIMIT_DEFAULT = 24
export const SEARCH_LIMIT_MAX = 50
export const SEARCH_QUERY_MAX = 200

export interface HighlightRun {
  text: string
  match: boolean
}

export type HighlightedText = HighlightRun[]

export interface SearchHit {
  kind: SearchType
  id: string
  title: string
  titleHighlight: HighlightedText
  snippet: HighlightedText
  headings?: string[]
  spaceId?: string
  spaceName?: string
  documentId?: string
  documentTitle?: string
  orgPath?: string[]
  updatedAt?: string
  semanticMatch?: boolean
  url: string
}

export interface SearchResults {
  query: string
  semanticEnabled: boolean
  degraded?: boolean
  availableTypes: SearchType[]
  hits: SearchHit[]
}

export const SEARCH_PATH = '/api/search'

export function searchPath(params: { q: string; type?: SearchType; spaceId?: string; limit?: number }): string {
  const qs = new URLSearchParams()
  qs.set('q', params.q)
  if (params.type) qs.set('type', params.type)
  if (params.spaceId) qs.set('spaceId', params.spaceId)
  if (params.limit) qs.set('limit', String(params.limit))
  return `${SEARCH_PATH}?${qs.toString()}`
}
