import { createHash } from 'node:crypto'
import type { EmbeddingsConfig } from '../config.ts'

export interface Embedder {
  readonly semanticRatio: number
  readonly minSimilarity: number
  /** Meaning-only hits more than this below the best one are dropped. */
  readonly semanticSpread: number
  readonly distribution: { mean: number; sigma: number }
  readonly configuredDimensions: number | null
  dimensions(): Promise<number | null>
  /** Whether the embeddings endpoint answers right now (not cached). */
  available(): Promise<boolean>
  embedDocuments(texts: readonly string[]): Promise<(number[] | null)[]>
  embedQuery(query: string): Promise<number[] | null>
}

interface EmbeddingApiResponse {
  data?: { index?: number; embedding?: unknown }[]
}

const DOC_BATCH_SIZE = 8
const DOC_TIMEOUT_MS = 60_000
const DOC_CACHE_MAX = 4096
const QUERY_CACHE_MAX = 512

function setLru<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > maxSize) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

function getLru<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const found = cache.get(key)
  if (found === undefined) return undefined
  cache.delete(key)
  cache.set(key, found)
  return found
}

function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function isValidVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every(n => typeof n === 'number' && Number.isFinite(n))
}

/**
 * OpenAI-compatible embeddings client for Meilisearch `userProvided` cross-lingual hybrid search.
 * Caches document vectors by SHA-256 content hash and query vectors in an LRU with in-flight
 * deduplication. Timeouts or upstream errors degrade cleanly to `null` (pure lexical search).
 */
export function createEmbedder(
  config: EmbeddingsConfig,
  onWarn?: (error: unknown, message: string) => void,
): Embedder {
  let detectedDimensions: number | null = null
  const docCache = new Map<string, number[]>()
  const queryCache = new Map<string, number[]>()
  const inFlightQueries = new Map<string, Promise<number[] | null>>()

  async function requestEmbeddings(inputs: readonly string[], timeoutMs: number): Promise<number[][]> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`

    const response = await fetch(config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: config.model, input: inputs }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      throw new Error(`Embeddings request failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
    }
    const raw: unknown = await response.json()
    const rows = raw && typeof raw === 'object' && 'data' in raw && Array.isArray((raw as EmbeddingApiResponse).data)
      ? (raw as { data: { index?: unknown; embedding?: unknown }[] }).data
      : null
    if (!rows || rows.length !== inputs.length) {
      throw new Error(`Embeddings response returned ${rows?.length ?? 0} vectors for ${inputs.length} inputs`)
    }
    const vectors = new Array<number[] | undefined>(inputs.length).fill(undefined)
    for (let i = 0; i < rows.length; i++) {
      const item = rows[i]
      const slot = typeof item.index === 'number' ? item.index : i
      if (!Number.isInteger(slot) || slot < 0 || slot >= inputs.length || vectors[slot] !== undefined) {
        throw new Error(`Invalid or duplicate embedding slot ${String(slot)}`)
      }
      const embedding = item.embedding
      if (!isValidVector(embedding)) throw new Error(`Invalid embedding vector at slot ${slot}`)
      if (config.dimensions !== undefined && embedding.length !== config.dimensions) {
        throw new Error(`Embedding dimension mismatch: expected ${config.dimensions}, got ${embedding.length}`)
      }
      if (detectedDimensions !== null && embedding.length !== detectedDimensions) {
        throw new Error(`Embedding dimension mismatch: expected ${detectedDimensions}, got ${embedding.length}`)
      }
      detectedDimensions = embedding.length
      vectors[slot] = embedding
    }
    if (vectors.some(v => v === undefined)) throw new Error('Embeddings response had missing vector indices')
    return vectors as number[][]
  }

  return {
    semanticRatio: config.semanticRatio,
    minSimilarity: config.minSimilarity,
    semanticSpread: config.semanticSpread,
    distribution: config.distribution,
    configuredDimensions: config.dimensions ?? null,

    async dimensions() {
      if (detectedDimensions !== null) return detectedDimensions
      try {
        const [vector] = await requestEmbeddings(['init'], DOC_TIMEOUT_MS)
        return vector.length
      } catch (error) {
        onWarn?.(error, 'Embeddings endpoint unavailable; falling back to lexical search')
        return null
      }
    },

    async available() {
      try {
        await requestEmbeddings(['ping'], DOC_TIMEOUT_MS)
        return true
      } catch {
        return false
      }
    },

    async embedDocuments(texts) {
      const result: (number[] | null)[] = new Array<number[] | null>(texts.length).fill(null)
      const missing: { idx: number; hash: string; text: string }[] = []

      for (let i = 0; i < texts.length; i++) {
        const text = texts[i].trim()
        if (!text) continue
        const key = textHash(text)
        const cached = getLru(docCache, key)
        if (cached) result[i] = cached
        else missing.push({ idx: i, hash: key, text })
      }

      for (let start = 0; start < missing.length; start += DOC_BATCH_SIZE) {
        const batch = missing.slice(start, start + DOC_BATCH_SIZE)
        try {
          const vectors = await requestEmbeddings(batch.map(item => item.text), DOC_TIMEOUT_MS)
          for (let j = 0; j < batch.length; j++) {
            const item = batch[j]
            setLru(docCache, item.hash, vectors[j], DOC_CACHE_MAX)
            result[item.idx] = vectors[j]
          }
        } catch (error) {
          onWarn?.(error, 'Document embedding batch failed; indexing without vectors')
        }
      }
      return result
    },

    async embedQuery(query) {
      const trimmed = query.trim()
      if (!trimmed || (trimmed.length === 1 && trimmed.charCodeAt(0) < 128)) return null

      const cacheKey = trimmed.toLowerCase()
      const cached = getLru(queryCache, cacheKey)
      if (cached) return cached

      const pending = inFlightQueries.get(cacheKey)
      if (pending) return pending

      const work = (async () => {
        try {
          const input = config.queryPrefix ? `${config.queryPrefix}${trimmed}` : trimmed
          const [vector] = await requestEmbeddings([input], config.queryTimeoutMs)
          setLru(queryCache, cacheKey, vector, QUERY_CACHE_MAX)
          return vector
        } catch (error) {
          onWarn?.(error, 'Query embedding failed; falling back to lexical search')
          return null
        } finally {
          inFlightQueries.delete(cacheKey)
        }
      })()
      inFlightQueries.set(cacheKey, work)
      return work
    },
  }
}
