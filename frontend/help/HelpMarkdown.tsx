import { msg } from '../i18n/messages.ts'
import { Fragment, useMemo, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Token, Tokens } from 'marked'
import { desktopConnectUrl, headingSlugger, helpPath, inlineText, lexHelp, resolveHelpLink } from '#shared/help.ts'
import { basePath, withBase } from '../lib/base.ts'
import { cx } from '../lib/utils.ts'
import { CopyButton, Icon } from '../ui/index.ts'
import { helpImageUrl, knownSlugs } from './catalog.ts'
import { highlight, languageOf } from './highlight.tsx'

interface Context {
  sourcePath: string
  slug: (text: string) => string
  onJump: (hash: string) => void
}

const CALLOUT = /^\[!(note|tip|important|warning|caution)\]\s*/i
const CALLOUT_TITLES = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' } as const

function HelpLink({ href, ctx, className, children }: { href: string; ctx: Context; className?: string; children: ReactNode }) {
  const link = resolveHelpLink(href, ctx.sourcePath, knownSlugs)
  switch (link?.kind) {
    case 'page': return <Link className={className} to={helpPath(link.slug, link.hash)}>{children}</Link>
    case 'app': return <Link className={className} to={link.href}>{children}</Link>
    case 'anchor': return (
      <a className={className} href={`#${link.hash}`} onClick={event => { event.preventDefault(); ctx.onJump(link.hash) }}>{children}</a>
    )
    case 'file': return <a className={className} href={withBase(link.href)}>{children}</a>
    case 'external': return <a className={className} href={link.href} target="_blank" rel="noopener noreferrer">{children}<Icon name="externalLink" size={11} /></a>
    case 'connect': return <a className={className} href={desktopConnectUrl(`${location.origin}${basePath()}`)}>{children}</a>
    default: return <>{children}</>
  }
}

/** A paragraph of nothing but links: it shows them as buttons. */
const onlyLinks = (tokens: readonly Token[]) =>
  tokens.some(token => token.type === 'link')
  && tokens.every(token => token.type === 'link' || (token.type === 'text' && !(token as Tokens.Text).text.trim()))

function inline(tokens: readonly Token[] | undefined, ctx: Context): ReactNode[] {
  return (tokens ?? []).map((token, i) => {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text
        return text.tokens?.length ? <Fragment key={i}>{inline(text.tokens, ctx)}</Fragment> : text.text
      }
      case 'escape': return (token as Tokens.Escape).text
      case 'strong': return <strong key={i}>{inline((token as Tokens.Strong).tokens, ctx)}</strong>
      case 'em': return <em key={i}>{inline((token as Tokens.Em).tokens, ctx)}</em>
      case 'del': return <del key={i}>{inline((token as Tokens.Del).tokens, ctx)}</del>
      case 'codespan': return <code key={i}>{(token as Tokens.Codespan).text}</code>
      case 'br': return <br key={i} />
      case 'link': {
        const link = token as Tokens.Link
        return <HelpLink key={i} href={link.href} ctx={ctx}>{inline(link.tokens, ctx)}</HelpLink>
      }
      case 'image': {
        const image = token as Tokens.Image
        const src = helpImageUrl(image.href, ctx.sourcePath)
        return src ? <img key={i} src={src} alt={image.text} loading="lazy" decoding="async" /> : image.text
      }
      default: return 'raw' in token ? token.raw : null
    }
  })
}

function CodeBlock({ code, info }: { code: string; info: string }) {
  const language = languageOf(info)
  const highlighted = useMemo(() => highlight(code, language), [code, language])
  return (
    <div className="fl-help-code">
      <div className="fl-help-code__bar">
        <span>{language || 'text'}</span>
        <CopyButton value={code} label={msg('Copy code')} />
      </div>
      <pre><code>{highlighted ?? code}</code></pre>
    </div>
  )
}

function blocks(tokens: readonly Token[], ctx: Context): ReactNode[] {
  return tokens.map((token, i) => {
    switch (token.type) {
      case 'space': return null
      case 'heading': {
        const heading = token as Tokens.Heading
        const content = inline(heading.tokens, ctx)
        if (heading.depth < 2 || heading.depth > 4) return <p key={i}>{content}</p>
        const id = ctx.slug(inlineText(heading.tokens).trim())
        const Tag = `h${heading.depth}` as 'h2' | 'h3' | 'h4'
        return (
          <Tag key={i} id={id}>
            {content}
            <a className="fl-help__anchor" href={`#${id}`} aria-label={msg('Link to this section')}
              onClick={event => { event.preventDefault(); ctx.onJump(id) }}>#</a>
          </Tag>
        )
      }
      case 'paragraph': {
        const paragraph = token as Tokens.Paragraph
        const only = paragraph.tokens.length === 1 ? paragraph.tokens[0] : undefined
        if (only?.type === 'image') {
          const image = only as Tokens.Image
          const src = helpImageUrl(image.href, ctx.sourcePath)
          return src ? (
            <figure key={i}>
              <img src={src} alt={image.text} loading="lazy" decoding="async" />
              {image.text && <figcaption>{image.text}</figcaption>}
            </figure>
          ) : null
        }
        if (onlyLinks(paragraph.tokens)) {
          const links = paragraph.tokens.filter((token): token is Tokens.Link => token.type === 'link')
          return (
            <p key={i} className="fl-help-actions">
              {links.map((link, n) => (
                <HelpLink key={n} href={link.href} ctx={ctx} className={cx('fl-btn', n === 0 && 'fl-btn--primary')}>{inline(link.tokens, ctx)}</HelpLink>
              ))}
            </p>
          )
        }
        return <p key={i}>{inline(paragraph.tokens, ctx)}</p>
      }
      case 'code': {
        const code = token as Tokens.Code
        return <CodeBlock key={i} code={code.text} info={code.lang ?? ''} />
      }
      case 'blockquote': {
        const quote = token as Tokens.Blockquote
        const first = quote.tokens[0]
        const marker = first?.type === 'paragraph' ? CALLOUT.exec((first as Tokens.Paragraph).text) : null
        if (!marker) return <blockquote key={i}>{blocks(quote.tokens, ctx)}</blockquote>
        const kind = marker[1]!.toLowerCase() as keyof typeof CALLOUT_TITLES
        // The marker's paragraph minus the marker: what follows it on the same or next lines.
        const lead = lexHelp((first as Tokens.Paragraph).text.slice(marker[0].length))
        return (
          <aside key={i} className={`fl-help-callout fl-help-callout--${kind}`} role="note">
            <strong>{CALLOUT_TITLES[kind]}</strong>
            {blocks(lead, ctx)}
            {blocks(quote.tokens.slice(1), ctx)}
          </aside>
        )
      }
      case 'list': {
        const list = token as Tokens.List
        const items = list.items.map((item, n) => (
          <li key={n}>
            {item.task && <input type="checkbox" checked={item.checked ?? false} readOnly aria-label={msg('Task')} />}
            {blocks(item.tokens, ctx)}
          </li>
        ))
        return list.ordered ? <ol key={i} start={list.start || undefined}>{items}</ol> : <ul key={i}>{items}</ul>
      }
      case 'table': {
        const table = token as Tokens.Table
        const align = (n: number) => table.align[n] ?? undefined
        return (
          <div key={i} className="fl-help-table">
            <table>
              <thead><tr>{table.header.map((cell, n) => <th key={n} style={{ textAlign: align(n) }}>{inline(cell.tokens, ctx)}</th>)}</tr></thead>
              <tbody>{table.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, n) => <td key={n} style={{ textAlign: align(n) }}>{inline(cell.tokens, ctx)}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
        )
      }
      case 'hr': return <hr key={i} />
      // Help pages are trusted Markdown, but raw HTML still shows as text rather than markup.
      case 'html': return <p key={i}>{(token as Tokens.HTML).text}</p>
      case 'text': {
        const text = token as Tokens.Text
        return <Fragment key={i}>{inline(text.tokens ?? [text], ctx)}</Fragment>
      }
      default: return null
    }
  })
}

/** A Help page's body. Headings get the anchors shared/help.ts gives them, so links and search land on them. */
export function HelpMarkdown({ markdown, sourcePath, onJump }: { markdown: string; sourcePath: string; onJump: (hash: string) => void }) {
  const tokens = useMemo(() => lexHelp(markdown), [markdown])
  return <>{blocks(tokens, { sourcePath, slug: headingSlugger(), onJump })}</>
}
