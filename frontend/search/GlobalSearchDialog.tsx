import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { DOCS_PATH } from '#shared/documents.ts'
import type { DriveResult } from '#shared/drive.ts'
import { docPage } from '#shared/pages.ts'
import { searchPath, type HighlightedText, type SearchHit, type SearchResults, type SearchType } from '#shared/search.ts'
import { api, errorMessage } from '../api.ts'
import { desktopApp } from '../desktopApp.ts'
import { runAsyncHook, usePluginRegistryVersion } from '../plugins/registry.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Badge, Button, Icon, Modal, TextInput } from '../ui/index.ts'
import { formatRelativeTime } from '../lib/utils.ts'

function HighlightRuns({ runs }: { runs: HighlightedText }) {
  return (
    <>
      {runs.map((run, i) =>
        run.match ? <mark key={i} className="fl-hl">{run.text}</mark> : <span key={i}>{run.text}</span>,
      )}
    </>
  )
}

const KIND_ICON = {
  document: 'file',
  space: 'book',
  comment: 'comment',
  org: 'org',
} as const

const KIND_LABEL: Record<SearchType | 'all', string> = {
  get all() { return msg('All') },
  get document() { return msg('Docs') },
  get space() { return msg('Spaces') },
  get comment() { return msg('Comments') },
  get org() { return msg('Orgs') },
}

/** Results belong to one query and filter; anything else on screen is from an earlier search. */
const searchKey = (query: string, type: SearchType | 'all') => `${type}\u0000${query}`

function GlobalSearchBody({ onClose, searchTypes }: { onClose: () => void; searchTypes: SearchType[] }) {
  const navigate = useNavigate()
  const pluginVersion = usePluginRegistryVersion()
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const listboxId = useId()

  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<SearchType | 'all'>('all')
  const [found, setFound] = useState<{ key: string; results: SearchResults } | null>(null)
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) return
    const controller = new AbortController()
    const key = searchKey(trimmed, typeFilter)
    const timer = setTimeout(async () => {
      try {
        const type = typeFilter === 'all' ? undefined : typeFilter
        const searched = await api<SearchResults>(searchPath({ q: trimmed, type, limit: 24 }), { signal: controller.signal })
        const res = await runAsyncHook('search.results', { query: trimmed, type, results: searched }, i => i.results)
        if (controller.signal.aborted) return
        setFound({ key, results: res })
        setSelectedIndex(0)
      } catch (err) {
        if (controller.signal.aborted) return
        setFailed({ key, message: errorMessage(err, msg('Search is temporarily unavailable.')) })
      }
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, typeFilter, pluginVersion])

  // With no query, the dialog doubles as a switcher for recently opened pages.
  const [recent, setRecent] = useState<SearchHit[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    api<DriveResult>(DOCS_PATH + '?view=recent&limit=8', { signal: controller.signal })
      .then(res => setRecent(res.documents.map(doc => ({
        kind: 'document' as const, id: doc.id, title: doc.title, url: docPage(doc.id),
        titleHighlight: [{ text: doc.title, match: false }], snippet: [],
        spaceName: doc.spaceName, updatedAt: doc.lastViewedAt ?? doc.updatedAt,
      }))))
      .catch(() => { if (!controller.signal.aborted) setRecent([]) })
    return () => controller.abort()
  }, [])
  const browsing = !query.trim()
  // Until this query's answer arrives, keep showing the last results with a spinner instead of claiming
  // there are none.
  const key = searchKey(query.trim(), typeFilter)
  const results = found?.results ?? null
  const error = failed?.key === key ? failed.message : null
  const pending = !browsing && found?.key !== key && !error
  const hits = browsing ? recent ?? [] : results?.hits ?? []

  useEffect(() => {
    if (hits.length === 0) return
    optionRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex, hits.length])

  // Filters come from the session: what a person can search doesn't depend on the query.
  const filters: Array<SearchType | 'all'> = searchTypes.length > 1 ? ['all', ...searchTypes] : []

  const openHit = (url: string) => {
    onClose()
    navigate(url)
  }
  // In the desktop app, Shift+Enter opens the result in a window of its own.
  const openHitInWindow = (url: string) => {
    onClose()
    desktopApp?.openWindow(url)
  }

  const activeDescendant = hits[selectedIndex] ? `${listboxId}-opt-${selectedIndex}` : undefined

  return (
    <div className="fl-search">
      <div className="fl-search__bar">
        <Icon name="search" size={18} className="fl-muted" />
        <TextInput
          ref={inputRef}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendant}
          aria-autocomplete="list"
          aria-label={msg('Search documents, spaces and comments')}
          className="fl-search-input"
          placeholder={msg('Search documents, spaces and comments…')}
          value={query}
          onChange={e => {
            const next = e.target.value
            setQuery(next)
            setSelectedIndex(0)
            if (!next.trim()) setFound(null)
          }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSelectedIndex(i => Math.min(Math.max(0, hits.length - 1), i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSelectedIndex(i => Math.max(0, i - 1))
            } else if (e.key === 'Home' && hits.length > 0) {
              e.preventDefault()
              setSelectedIndex(0)
            } else if (e.key === 'End' && hits.length > 0) {
              e.preventDefault()
              setSelectedIndex(hits.length - 1)
            } else if (e.key === 'Enter' && hits[selectedIndex]) {
              e.preventDefault()
              if (e.shiftKey && desktopApp) openHitInWindow(hits[selectedIndex].url)
              else openHit(hits[selectedIndex].url)
            }
          }}
        />
        {pending && <span className="fl-spinner" aria-hidden="true" />}
        <span className="fl-kbd">Esc</span>
      </div>

      {browsing ? <div className="fl-search__label">{msg('Recently opened')}</div> : (
        <div className="fl-between">
          <div className="fl-row" role="group" aria-label={msg('Result type')}>
            {filters.map(kind => (
              <Button key={kind} size="sm" variant={typeFilter === kind ? 'primary' : 'ghost'} aria-pressed={typeFilter === kind}
                onClick={() => setTypeFilter(kind)}>
                {KIND_LABEL[kind]}
              </Button>
            ))}
          </div>
          {results?.degraded && (
            <span className="fl-faint fl-small" title={msg('The search service is unavailable, so Folio searches page text directly. Results may be fewer.')}>
              <Icon name="alert" size={12} /> {msg('Basic search')}</span>
          )}
          {results?.semanticEnabled && !results.degraded && (
            <span className="fl-faint fl-small" title={msg('Results include pages with a similar meaning, in any language.')}>
              <Icon name="sparkles" size={12} /> {msg('Matching meaning too')}</span>
          )}
        </div>
      )}

      {error && <Alert tone="danger">{error}</Alert>}

      <div id={listboxId} role="listbox" aria-label={browsing ? msg('Recently opened') : msg('Search results')} className="fl-search__results">
        {browsing && recent && !recent.length ? (
          <div className="fl-search__empty">{msg('Type keywords or a question in any language to search documents, spaces and discussions.')}</div>
        ) : !browsing && hits.length === 0 && !pending && !error ? (
          <div className="fl-search__empty">{msg('No matching documents found for “{query}”.', { query })}</div>
        ) : (
          hits.map((hit, idx) => (
            <button
              key={`${hit.kind}-${hit.id}`}
              id={`${listboxId}-opt-${idx}`}
              ref={el => { optionRefs.current[idx] = el }}
              type="button"
              role="option"
              aria-selected={idx === selectedIndex}
              className="fl-search__hit"
              onClick={event => (event.shiftKey && desktopApp ? openHitInWindow(hit.url) : openHit(hit.url))}
              onMouseEnter={() => setSelectedIndex(idx)}
            >
              <div className="fl-search__hit-head">
                <Icon name={KIND_ICON[hit.kind]} size={15} />
                <strong><HighlightRuns runs={hit.titleHighlight} /></strong>
                {hit.spaceName && hit.kind !== 'space' && <Badge>{hit.spaceName}</Badge>}
                {hit.semanticMatch && <Badge tone="accent">{msg('Similar meaning')}</Badge>}
                {hit.updatedAt && <span className="fl-search__time">{formatRelativeTime(hit.updatedAt)}</span>}
              </div>
              {hit.snippet.length > 0 && <p><HighlightRuns runs={hit.snippet} /></p>}
            </button>
          ))
        )}
      </div>
      <div className="fl-search__keys" aria-hidden="true">
        {msg('↑↓ Select')} <span>{msg('Enter Open')}</span> {desktopApp && <span>{msg('Shift+Enter New window')}</span>} {msg('Esc Close')}
      </div>
    </div>
  )
}

export function GlobalSearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { session } = useSession()
  const userId = session?.user?.id ?? 'anon'

  return (
    <Modal open={open} onClose={onClose} variant="search" ariaLabel={msg('Global search')}>
      {open && <GlobalSearchBody key={userId} onClose={onClose} searchTypes={session?.searchTypes ?? []} />}
    </Modal>
  )
}
