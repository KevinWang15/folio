import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AppFrame, formatRelativeTime, navigate, notify, paths, usePageTitle, usePluginStorage, useSession, workspace } from '@folio/host'
import { Button, Icon, IconButton } from '@folio/ui'
import { DEFAULT_PREFS, PREFS_KEY, SHORTCUTS_KEY } from './prefs.js'

function greeting(name) {
  const hour = new Date().getHours()
  const part = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  return `${part}, ${name.split(' ')[0]}`
}

function useLoaded(load, deps) {
  const [state, setState] = useState({ data: null, error: null })
  useEffect(() => {
    let alive = true
    load().then(data => alive && setState({ data, error: null }), error => alive && setState({ data: null, error }))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return state
}

function SearchBox({ onPin }) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState([])
  const [active, setActive] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const q = query.trim()
    if (!q) return
    const mine = ++seq.current
    const timer = setTimeout(() => {
      workspace.search(q, { type: 'document', limit: 6 })
        .then(res => { if (mine === seq.current) { setHits(res.hits); setActive(0) } })
        .catch(() => undefined)
    }, 180)
    return () => clearTimeout(timer)
  }, [query])
  const openHit = hit => navigate(paths.doc(hit.documentId ?? hit.id))
  const shown = query.trim() ? hits : []
  return (
    <div className="rr-search">
      <div className="rr-search__field">
        <Icon name="search" size={18} />
        <input value={query} placeholder="Search your pages" aria-label="Search your pages" autoFocus
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(i + 1, shown.length - 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(i - 1, 0)) }
            if (e.key === 'Enter' && shown[active]) openHit(shown[active])
            if (e.key === 'Escape') setQuery('')
          }} />
      </div>
      {shown.length > 0 && (
        <ul className="rr-search__hits" role="listbox" aria-label="Results">
          {shown.map((hit, i) => (
            <li key={hit.id} role="option" aria-selected={i === active} className={i === active ? 'is-active' : undefined}
              onMouseEnter={() => setActive(i)}>
              <button type="button" className="rr-search__hit" onClick={() => openHit(hit)}>
                <strong>{hit.title}</strong>
                <span>{hit.spaceName}</span>
              </button>
              <IconButton size="sm" variant="ghost" icon="pin" label={`Add ${hit.title} to shortcuts`}
                onClick={() => onPin({ id: hit.documentId ?? hit.id, title: hit.title })} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ReadingRoom({ ctx }) {
  usePageTitle('Home')
  const { session } = useSession()
  const [prefs] = usePluginStorage(ctx, PREFS_KEY, DEFAULT_PREFS)
  const show = { ...DEFAULT_PREFS, ...prefs }
  const [shortcuts, setShortcuts] = usePluginStorage(ctx, SHORTCUTS_KEY, [])
  const recent = useLoaded(() => workspace.recent(6), [])
  const spaces = useLoaded(() => workspace.spaces(), [])
  const [creating, setCreating] = useState(false)

  const pin = page => {
    if (shortcuts.some(item => item.id === page.id)) return
    void setShortcuts([...shortcuts, page].slice(-12))
    notify.success(`Added “${page.title}” to shortcuts`)
  }
  const newPage = async () => {
    const space = spaces.data?.find(s => s.kind === 'personal') ?? spaces.data?.[0]
    if (!space) return
    setCreating(true)
    try { navigate(paths.doc((await workspace.createPage({ spaceId: space.id })).id)) } finally { setCreating(false) }
  }

  return (
    <AppFrame
      topbarLeft={<h1 className="fl-topbar__title">Home</h1>}
      topbarRight={<Button size="sm" variant="primary" icon="plus" busy={creating} onClick={newPage}>New page</Button>}
    >
      <div className="rr">
        <header className="rr__hero">
          <p className="rr__date">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          <h2>{greeting(session?.user?.name ?? 'there')}</h2>
          <SearchBox onPin={pin} />
        </header>

        {show.shortcuts && (
          <section className="rr__section" aria-label="Shortcuts">
            <h3>Shortcuts</h3>
            {shortcuts.length === 0
              ? <p className="rr__empty">Search for a page and choose the pin to keep it here.</p>
              : (
                <ul className="rr__shortcuts">
                  {shortcuts.map(item => (
                    <li key={item.id}>
                      <Link to={paths.doc(item.id)}><Icon name="file" size={15} />{item.title}</Link>
                      <IconButton size="sm" variant="ghost" icon="close" label={`Remove ${item.title}`}
                        onClick={() => setShortcuts(shortcuts.filter(other => other.id !== item.id))} />
                    </li>
                  ))}
                </ul>
              )}
          </section>
        )}

        {show.recent && (
          <section className="rr__section" aria-label="Continue reading">
            <h3>Continue reading</h3>
            {recent.error ? <p className="rr__empty">Couldn’t load recent pages.</p>
              : !recent.data ? <p className="rr__empty">Loading…</p>
              : recent.data.length === 0 ? <p className="rr__empty">Pages you open will show up here.</p>
              : (
                <ul className="rr__cards">
                  {recent.data.map(doc => (
                    <li key={doc.id}>
                      <Link to={paths.doc(doc.id)} className="rr__card">
                        <strong>{doc.title || 'Untitled'}</strong>
                        <span>{doc.spaceName} · {formatRelativeTime(doc.updatedAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        )}

        {show.spaces && spaces.data && (
          <section className="rr__section" aria-label="Spaces">
            <h3>Spaces</h3>
            <ul className="rr__cards rr__cards--spaces">
              {spaces.data.map(space => (
                <li key={space.id}>
                  <Link to={paths.space(space.id)} className="rr__card">
                    <strong><Icon name={space.kind === 'personal' ? 'folder' : 'book'} size={15} /> {space.name}</strong>
                    <span>{space.description || `${space.docCount} pages`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="rr__classic"><Link to="/home/classic">Open Folio’s Home</Link></p>
      </div>
    </AppFrame>
  )
}
