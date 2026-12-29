import { msg } from '../i18n/messages.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { useMemo, type MouseEvent } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { docMarkdownPath, docPagePath, docsCatalog, rewriteDocLinks } from '#shared/docs.ts'
import { withBase } from '../lib/base.ts'
import { cx } from '../lib/utils.ts'
import { Icon, MarkdownText } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

// The public docs pages, bundled with this page. The server serves the same files as Markdown.
const files = import.meta.glob<string>('../../docs/*.md', { query: '?raw', import: 'default', eager: true })
const pages = docsCatalog(Object.fromEntries(Object.entries(files).map(([path, source]) => [path.split('/').pop()!.slice(0, -3), source])))

/** /help/<slug>. The docs are written in English only, like the API they describe. */
export default function DocsPage() {
  const { slug = pages[0]?.slug ?? '' } = useParams<{ slug: string }>()
  const navigate = useNavigate()
  const page = pages.find(candidate => candidate.slug === slug)
  usePageTitle(page ? page.title : msg('Docs'))
  const body = useMemo(() => page && rewriteDocLinks(page.body, (target, hash) => docPagePath(target) + hash), [page])
  if (!page || !body) return <Navigate to={docPagePath(pages[0]!.slug)} replace />

  // Follow links to other docs pages inside the app.
  const onClick = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as HTMLElement).closest('a')
    const href = link?.getAttribute('href')
    if (!href || !href.startsWith('/') || event.metaKey || event.ctrlKey || event.shiftKey || link?.target) return
    event.preventDefault()
    navigate(href)
  }

  const sections = [...new Set(pages.map(p => p.section))]
  return (
    <AppFrame topbarLeft={<span className="fl-topbar__title">{msg('Docs')} / {page.title}</span>}>
      <div className="fl-page" data-plugins-page="true">
        <div className="fl-docs">
          <nav className="fl-docs__nav" aria-label={msg('Docs')}>
            {sections.map(section => (
              <div key={section} className="fl-docs__section">
                <span>{section}</span>
                {pages.filter(p => p.section === section).map(p => (
                  <Link key={p.slug} to={docPagePath(p.slug)} className={cx(p.slug === page.slug && 'is-active')} aria-current={p.slug === page.slug ? 'page' : undefined}>
                    {p.title}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <article className="fl-docs__page" lang="en" onClick={onClick}>
            <a className="fl-docs__markdown" href={withBase(docMarkdownPath(page.slug))}><Icon name="code" size={14} /> Markdown</a>
            <MarkdownText content={body} />
          </article>
        </div>
      </div>
    </AppFrame>
  )
}
