import { Fragment, type ReactNode } from 'react'
import { Lexer, type Token, type Tokens } from 'marked'
import { safeHref } from '../lib/utils.ts'

/** Safe, zero-dangerouslySetInnerHTML React Markdown renderer for AI answers and previews. */
function renderInline(tokens: Token[] | undefined): ReactNode {
  if (!tokens) return null
  return tokens.map((tok, i) => {
    const key = `${tok.type}-${i}`
    switch (tok.type) {
      case 'text': {
        const t = tok as Tokens.Text
        return <Fragment key={key}>{t.tokens ? renderInline(t.tokens) : t.text}</Fragment>
      }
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
        return (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer">
            {renderInline(link.tokens)}
          </a>
        )
      }
      default:
        return <Fragment key={key}>{'raw' in tok ? String(tok.raw) : ''}</Fragment>
    }
  })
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
        if (h.depth === 1) return <h3 key={key} style={{ margin: '10px 0 4px' }}>{content}</h3>
        if (h.depth === 2) return <h4 key={key} style={{ margin: '8px 0 4px' }}>{content}</h4>
        return <strong key={key} style={{ display: 'block', margin: '6px 0 2px' }}>{content}</strong>
      }
      case 'paragraph':
        return <p key={key} style={{ margin: '6px 0' }}>{renderInline((tok as Tokens.Paragraph).tokens)}</p>
      case 'code': {
        const c = tok as Tokens.Code
        return (
          <pre key={key} style={{ margin: '8px 0', padding: '10px 12px', borderRadius: 8, background: 'var(--fl-bg-subtle)', overflowX: 'auto' }}>
            <code>{c.text}</code>
          </pre>
        )
      }
      case 'blockquote':
        return (
          <blockquote
            key={key}
            style={{ margin: '8px 0', paddingLeft: 12, borderLeft: '3px solid var(--fl-accent)', color: 'var(--fl-text-muted)' }}
          >
            {renderBlocks((tok as Tokens.Blockquote).tokens)}
          </blockquote>
        )
      case 'list': {
        const list = tok as Tokens.List
        const Tag = list.ordered ? 'ol' : 'ul'
        return (
          <Tag key={key} style={{ margin: '6px 0', paddingLeft: 20 }}>
            {list.items.map((item, j) => (
              <li key={j} style={{ margin: '3px 0' }}>
                {renderBlocks(item.tokens)}
              </li>
            ))}
          </Tag>
        )
      }
      case 'table': {
        const tbl = tok as Tokens.Table
        return (
          <div key={key} className="fl-table-wrap" style={{ margin: '8px 0' }}>
            <table className="fl-table">
              <thead>
                <tr>{tbl.header.map((cell, c) => <th key={c}>{renderInline(cell.tokens)}</th>)}</tr>
              </thead>
              <tbody>
                {tbl.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, c) => <td key={c}>{renderInline(cell.tokens)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'hr':
        return <hr key={key} style={{ border: 0, borderTop: '1px solid var(--fl-border)', margin: '10px 0' }} />
      case 'text': {
        const t = tok as Tokens.Text
        return <span key={key}>{t.tokens ? renderInline(t.tokens) : t.text}</span>
      }
      default:
        return null
    }
  })
}

export function MarkdownText({ content }: { content: string }) {
  const tokens = Lexer.lex(content || '', { gfm: true })
  return <div>{renderBlocks(tokens)}</div>
}
