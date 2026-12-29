import { classHighlighter, highlightCode } from '@lezer/highlight'
import { parser as css } from '@lezer/css'
import { parser as html } from '@lezer/html'
import { parser as javascript } from '@lezer/javascript'
import { parser as json } from '@lezer/json'
import type { Parser } from '@lezer/common'
import type { ReactNode } from 'react'

// The languages Help's code is in, loaded with the Help page only. Shell and plain text stay unhighlighted.
const PARSERS: Record<string, () => Parser> = {
  javascript: () => javascript,
  jsx: () => javascript.configure({ dialect: 'jsx' }),
  typescript: () => javascript.configure({ dialect: 'ts' }),
  tsx: () => javascript.configure({ dialect: 'ts jsx' }),
  json: () => json,
  css: () => css,
  html: () => html,
}
const ALIASES: Record<string, string> = { js: 'javascript', mjs: 'javascript', ts: 'typescript', jsonc: 'json', xml: 'html', svg: 'html' }

export const languageOf = (info: string) => {
  const name = info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return ALIASES[name] ?? name
}

/** Code as spans with `tok-*` classes (styled in _help.scss), or null for a language Help doesn't highlight. */
export function highlight(code: string, language: string): ReactNode[] | null {
  const parser = PARSERS[language]?.()
  if (!parser) return null
  const out: ReactNode[] = []
  highlightCode(code, parser.parse(code), classHighlighter,
    (text, classes) => out.push(classes ? <span key={out.length} className={classes}>{text}</span> : text),
    () => out.push('\n'))
  return out
}
