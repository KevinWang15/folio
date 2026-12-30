import { msg } from '../i18n/messages.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { HELP_PATH, helpMarkdownPath, helpPageMarkdown, helpPath, LLMS_FULL_PATH, LLMS_PATH, type HelpHeading, type HelpPage as Page } from '#shared/help.ts'
import { basePath, withBase } from '../lib/base.ts'
import { cx, prefersReducedMotion } from '../lib/utils.ts'
import { Button, CopyButton, EmptyState, Icon } from '../ui/index.ts'
import { Topbar } from '../workspace/AppFrame.tsx'
import { helpCatalog } from '../help/catalog.ts'
import { HelpMarkdown } from '../help/HelpMarkdown.tsx'
import { HelpSearch } from '../help/HelpSearch.tsx'

// A heading counts as current once it scrolls above this line, in pixels from the top of the page area.
const READING_LINE = 120

/** The heading being read: the last one above the reading line, as the page scrolls. */
function useActiveHeading(scroller: HTMLElement | null, headings: readonly HelpHeading[]): string {
  const [active, setActive] = useState('')
  useEffect(() => {
    if (!scroller) return
    const update = () => {
      const top = scroller.getBoundingClientRect().top + READING_LINE
      let current = ''
      for (const heading of headings) {
        const element = document.getElementById(heading.id)
        if (element && element.getBoundingClientRect().top <= top) current = heading.id
      }
      setActive(current)
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    return () => scroller.removeEventListener('scroll', update)
  }, [scroller, headings])
  return active
}

/**
 * The entry a list of headings marks as current. The list may show only some levels, so when the heading
 * being read isn't in it, the nearest shown heading before it is: the section that heading sits in.
 */
function currentIn(headings: readonly HelpHeading[], active: string, shown: (heading: HelpHeading) => boolean): string {
  for (let index = headings.findIndex(heading => heading.id === active); index >= 0; index--) {
    if (shown(headings[index]!)) return headings[index]!.id
  }
  return ''
}

/** Highlights `term` in `root` with the CSS Custom Highlight API, where the browser has it. */
function useTermHighlight(root: HTMLElement | null, term: string | null) {
  useEffect(() => {
    const registry = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights
    const HighlightClass = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!root || !term || !registry || !HighlightClass) return
    const ranges: Range[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const needle = term.toLowerCase()
    for (let node = walker.nextNode(); node && ranges.length < 200; node = walker.nextNode()) {
      const text = node.textContent?.toLowerCase() ?? ''
      for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + needle.length)
        ranges.push(range)
      }
    }
    registry.set('fl-help-term', new HighlightClass(...ranges))
    return () => { registry.delete('fl-help-term') }
  }, [root, term])
}

const isSection = (heading: HelpHeading) => heading.level === 2
const isInOutline = (heading: HelpHeading) => heading.level <= 3

function Nav({ page, headings, active, onJump, onOpen }: { page: Page; headings: readonly HelpHeading[]; active: string; onJump: (id: string) => void; onOpen: () => void }) {
  const currentSection = currentIn(headings, active, isSection)
  return (
    <nav className="fl-help-nav" aria-label={msg('Help pages')}>
      {helpCatalog.sections.map(section => (
        <div key={section.title} className="fl-help-nav__section">
          <span>{section.title}</span>
          {section.pages.map(item => {
            const current = item.slug === page.slug
            return (
              <div key={item.slug}>
                <Link to={helpPath(item.slug)} className={cx(current && 'is-current')} aria-current={current ? 'page' : undefined} onClick={onOpen}>{item.navTitle}</Link>
                {current && headings.some(isSection) && (
                  <div className="fl-help-nav__headings">
                    {headings.filter(isSection).map(heading => (
                      <a key={heading.id} href={`#${heading.id}`} className={cx(currentSection === heading.id && 'is-active')}
                        onClick={event => { event.preventDefault(); onJump(heading.id); onOpen() }}>{heading.text}</a>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ))}
    </nav>
  )
}

function OnThisPage({ headings, active, onJump }: { headings: readonly HelpHeading[]; active: string; onJump: (id: string) => void }) {
  const shown = headings.filter(isInOutline)
  const current = currentIn(headings, active, isInOutline)
  if (shown.length < 2) return null
  return (
    <nav className="fl-help-toc" aria-label={msg('On this page')}>
      <span>{msg('On this page')}</span>
      {shown.map(heading => (
        <a key={heading.id} href={`#${heading.id}`} data-level={heading.level} className={cx(current === heading.id && 'is-active')}
          onClick={event => { event.preventDefault(); onJump(heading.id) }}>{heading.text}</a>
      ))}
    </nav>
  )
}

function ForAiTools({ page }: { page: Page }) {
  const markdown = useMemo(() => helpPageMarkdown(page, helpCatalog, `${window.location.origin}${basePath()}`), [page])
  return (
    <section className="fl-help-ai" aria-label={msg('For AI tools')}>
      <span>{msg('For AI tools')}</span>
      <a href={withBase(helpMarkdownPath(page.slug))}><Icon name="code" size={14} />{msg('This page as Markdown')}</a>
      <a href={withBase(LLMS_PATH)}><Icon name="list" size={14} />llms.txt</a>
      <a href={withBase(LLMS_FULL_PATH)}><Icon name="file" size={14} />llms-full.txt</a>
      <CopyButton value={markdown} label={msg('Copy page as Markdown')} />
    </section>
  )
}

function Pager({ page }: { page: Page }) {
  const index = helpCatalog.pages.indexOf(page)
  const previous = helpCatalog.pages[index - 1]
  const next = helpCatalog.pages[index + 1]
  return (
    <nav className="fl-help-pager" aria-label={msg('Previous and next page')}>
      {previous ? (
        <Link to={helpPath(previous.slug)}>
          <span><Icon name="chevronLeft" size={13} />{msg('Previous')}</span>
          <strong>{previous.title}</strong>
        </Link>
      ) : <span />}
      {next && (
        <Link to={helpPath(next.slug)} className="fl-help-pager__next">
          <span>{msg('Next')}<Icon name="chevronRight" size={13} /></span>
          <strong>{next.title}</strong>
        </Link>
      )}
    </nav>
  )
}

/** /help and /help/<slug>: Folio Help. The pages are written in English, like the APIs they describe. */
export default function HelpPage() {
  const slug = useParams()['*']?.replace(/\/+$/, '') ?? ''
  const page = helpCatalog.bySlug.get(slug)
  const location = useLocation()
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [article, setArticle] = useState<HTMLElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const lastPage = useRef<string | null>(null)
  usePageTitle(page?.slug ? `${page.title} · ${msg('Help')}` : msg('Help'))

  const headings = page?.headings ?? []
  const active = useActiveHeading(scroller, headings)
  const term = (location.state as { term?: string | null } | null)?.term ?? null
  useTermHighlight(article, term)

  const jump = useCallback((id: string, smooth = true) => {
    const target = document.getElementById(id)
    if (!target || !scroller) return
    scroller.scrollTo({ top: target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' })
    if (window.location.hash !== `#${id}`) window.history.replaceState(window.history.state, '', `#${id}`)
  }, [scroller])

  // A new page starts at the top, or at the heading in the address.
  useLayoutEffect(() => {
    if (!scroller || !page) return
    const hash = decodeURIComponent(location.hash.slice(1))
    if (lastPage.current !== page.slug || hash) {
      if (hash) {
        jump(hash, false)
        // Late layout (fonts, images, styles) can move the heading; settle on it again.
        const frame = requestAnimationFrame(() => jump(hash, false))
        const timer = setTimeout(() => jump(hash, false), 300)
        lastPage.current = page.slug
        return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
      }
      scroller.scrollTo({ top: 0 })
    }
    lastPage.current = page.slug
  }, [scroller, page, location.hash, jump])

  if (!page) {
    return (
      <>
      <Topbar title={<h1 className="fl-topbar__title">{msg('Help')}</h1>} />
        <div className="fl-page">
          <EmptyState icon="info" title={msg('This Help page doesn’t exist')}
            action={<Link to={HELP_PATH} className="fl-btn fl-btn--primary">{msg('Open Help')}</Link>} />
        </div>
      </>
    )
  }

  return (
    <>
      <Topbar title={
      <nav className="fl-breadcrumbs fl-help-crumbs" aria-label={msg('Breadcrumb')}>
        <Link to={HELP_PATH}>{msg('Help')}</Link><span>/</span><span>{page.section}</span><span>/</span><strong>{page.navTitle}</strong>
      </nav>
    } />
      <div className="fl-page fl-help-scroller" ref={setScroller} data-plugins-page="true">
        <div className="fl-help">
          <aside className="fl-help__side">
            <HelpSearch onOpen={() => setMenuOpen(false)} />
            <Button size="sm" icon="menu" className="fl-help__menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>
              {msg('All Help pages')}
            </Button>
            <div className={cx('fl-help__nav', menuOpen && 'is-open')}>
              <Nav page={page} headings={headings} active={active} onJump={id => jump(id)} onOpen={() => setMenuOpen(false)} />
            </div>
          </aside>
          <article className="fl-help__article" lang="en" ref={setArticle}>
            <header className="fl-help__head">
              <p>{page.section}</p>
              <h1>{page.title}</h1>
              {page.summary && <p className="fl-help__summary">{page.summary}</p>}
            </header>
            <div className="fl-help__body">
              <HelpMarkdown markdown={page.body} sourcePath={page.sourcePath} onJump={id => jump(id)} />
            </div>
            <Pager page={page} />
          </article>
          <aside className="fl-help__aside">
            <OnThisPage headings={headings} active={active} onJump={id => jump(id)} />
            <ForAiTools page={page} />
          </aside>
        </div>
      </div>
    </>
  )
}
