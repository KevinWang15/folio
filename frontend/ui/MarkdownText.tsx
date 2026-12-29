import { msg } from '../i18n/messages.ts'
import { Fragment, type ReactNode } from 'react'
import { Lexer, walkTokens, type Token, type Tokens } from 'marked'
import { safeHref } from '../lib/safeHref.ts'

function renderInline(tokens: Token[] | undefined): ReactNode {
  if (!tokens) return null
  return tokens.map((tok, i) => {
    const key = `${tok.type}-${i}`
    switch (tok.type) {
      case 'text': {
        const t = tok as Tokens.Text
        return <Fragment key={key}>{t.tokens ? renderInline(t.tokens) : t.text}</Fragment>
      }
      case 'escape':
        return <Fragment key={key}>{(tok as Tokens.Escape).text}</Fragment>
      case 'strong':
        return <strong key={key}>{renderInline((tok as Tokens.Strong).tokens)}</strong>
      case 'em':
        return <em key={key}>{renderInline((tok as Tokens.Em).tokens)}</em>
      case 'del':
        return <del key={key}>{renderInline((tok as Tokens.Del).tokens)}</del>
      case 'codespan':
        return <code key={key}>{(tok as Tokens.Codespan).text}</code>
      case 'br':
        return <br key={key} />
      case 'link': {
        const link = tok as Tokens.Link
        const href = safeHref(link.href)
        if (!href) return <Fragment key={key}>{renderInline(link.tokens)}</Fragment>
        const external = href.startsWith('http://') || href.startsWith('https://')
        return (
          <a key={key} href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
            {renderInline(link.tokens)}
          </a>
        )
      }
      case 'image': {
        const img = tok as Tokens.Image
        const src = safeHref(img.href)
        if (!src) return <Fragment key={key}>{img.text || ''}</Fragment>
        return <img key={key} src={src} alt={img.text || ''} className="fl-md__img" />
      }
      default:
        return <Fragment key={key}>{'text' in tok && typeof tok.text === 'string' ? tok.text : 'raw' in tok ? String(tok.raw) : ''}</Fragment>
    }
  })
}

const ALERTS = {
  note: () => msg('Note'),
  tip: () => msg('Tip'),
  important: () => msg('Important'),
  warning: () => msg('Warning'),
  caution: () => msg('Caution'),
} as const
const ALERT_MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*\n?/i

// GitHub-style alerts: a blockquote whose first line is [!TIP] and similar.
// Returns the kind and the quote's tokens with the marker removed.
function githubAlert(tokens: Token[]): { kind: keyof typeof ALERTS; tokens: Token[] } | null {
  const [first, ...rest] = tokens
  if (first?.type !== 'paragraph') return null
  const match = ALERT_MARKER.exec(first.raw)
  if (!match) return null
  const strip = (inline: Token[] | undefined): Token[] | undefined => {
    if (!inline?.length) return inline
    const [head, ...tail] = inline
    if (head!.type !== 'text') return inline
    const text = (head as Tokens.Text).text.replace(ALERT_MARKER, '')
    return [{ ...head, text, raw: text, tokens: strip((head as Tokens.Text).tokens) } as Token, ...tail]
  }
  const paragraph = { ...first, tokens: strip((first as Tokens.Paragraph).tokens) } as Token
  const body = (paragraph as Tokens.Paragraph).tokens?.some(t => t.type !== 'text' || (t as Tokens.Text).text.trim()) ? [paragraph, ...rest] : rest
  return { kind: match[1]!.toLowerCase() as keyof typeof ALERTS, tokens: body }
}

function renderBlocks(tokens: Token[]): ReactNode {
  return tokens.map((tok, i) => {
    const key = `${tok.type}-${i}`
    switch (tok.type) {
      case 'space':
        return null
      case 'heading': {
        const h = tok as Tokens.Heading
        const content = renderInline(h.tokens)
        if (h.depth === 1) return <h3 key={key} className="fl-md__h1">{content}</h3>
        if (h.depth === 2) return <h4 key={key} className="fl-md__h2">{content}</h4>
        return <strong key={key} className="fl-md__h3">{content}</strong>
      }
      case 'paragraph':
        return <p key={key} className="fl-md__p">{renderInline((tok as Tokens.Paragraph).tokens)}</p>
      case 'code': {
        const c = tok as Tokens.Code
        return (
          <pre key={key} className="fl-md__pre">
            <code>{c.text}</code>
          </pre>
        )
      }
      case 'blockquote': {
        const quote = tok as Tokens.Blockquote
        const alert = githubAlert(quote.tokens)
        if (alert) return (
          <div key={key} className={`fl-md__alert fl-md__alert--${alert.kind}`} role="note">
            <strong className="fl-md__alert-title">{ALERTS[alert.kind]()}</strong>
            {renderBlocks(alert.tokens)}
          </div>
        )
        return (
          <blockquote key={key} className="fl-md__quote">
            {renderBlocks(quote.tokens)}
          </blockquote>
        )
      }
      case 'list': {
        const list = tok as Tokens.List
        const hasTasks = list.items.some(item => item.task)
        if (list.ordered) {
          return (
            <ol key={key} className="fl-md__list" start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined}>
              {list.items.map((item, j) => (
                <li key={j} className="fl-md__li">{renderBlocks(item.tokens)}</li>
              ))}
            </ol>
          )
        }
        return (
          <ul key={key} className={hasTasks ? 'fl-md__list fl-md__list--tasks' : 'fl-md__list'}>
            {list.items.map((item, j) => (
              <li key={j} className={item.task ? 'fl-md__li fl-md__task' : 'fl-md__li'}>
                {item.task && <input type="checkbox" checked={Boolean(item.checked)} readOnly tabIndex={-1} aria-hidden="true" />}
                <span>{renderBlocks(item.tokens)}</span>
              </li>
            ))}
          </ul>
        )
      }
      case 'table': {
        const tbl = tok as Tokens.Table
        return (
          <div key={key} className="fl-table-wrap fl-md__table">
            <table className="fl-table">
              <thead>
                <tr>
                  {tbl.header.map((cell, c) => (
                    <th key={c} style={tbl.align[c] ? { textAlign: tbl.align[c]! } : undefined}>
                      {renderInline(cell.tokens)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tbl.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} style={tbl.align[c] ? { textAlign: tbl.align[c]! } : undefined}>
                        {renderInline(cell.tokens)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'hr':
        return <hr key={key} className="fl-md__hr" />
      case 'html': {
        const h = tok as Tokens.HTML
        return <p key={key} className="fl-md__p">{h.text}</p>
      }
      case 'text': {
        const t = tok as Tokens.Text
        return <span key={key}>{t.tokens ? renderInline(t.tokens) : t.text}</span>
      }
      default:
        return 'raw' in tok ? <p key={key} className="fl-md__p">{String(tok.raw)}</p> : null
    }
  })
}

/**
 * Renders Markdown as React elements, without dangerouslySetInnerHTML, supporting GFM tables,
 * task checklists, ordered list start offsets, escape unescaping, and verified URLs.
 */
export function MarkdownText({ content, resolveUrl }: { content: string | Token[]; resolveUrl?: (url: string) => string }) {
  const tokens = typeof content === 'string' ? Lexer.lex(content, { gfm: true }) : structuredClone(content)
  if (resolveUrl) walkTokens(tokens, token => {
    if (token.type === 'image' || token.type === 'link') token.href = resolveUrl(token.href)
  })
  return <div className="fl-md">{renderBlocks(tokens)}</div>
}
