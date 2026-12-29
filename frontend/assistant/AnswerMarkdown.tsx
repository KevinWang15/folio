import type { MouseEvent } from 'react'
import { MarkdownText as ByokMarkdownText } from '@kevinwang15/byok-ai'
import { basePath, withoutBase } from '../lib/base.ts'
import { useAssistant } from './config.ts'
import { answerHref } from './links.ts'

/**
 * Renders AI answers using `@kevinwang15/byok-ai`'s read-only Markora Markdown view.
 * Links are validated through `answerHref`: Folio pages navigate in-app; external http(s) URLs
 * open in a new tab; unverified schemes or broken links render as plain text.
 */
export function AnswerMarkdown() {
  const { config, navigated } = useAssistant()
  const onOpenLink = (href: string, event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    if (!href.startsWith('/')) {
      event.preventDefault()
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    config.onOpenLink?.(withoutBase(href), event)
    if (event.defaultPrevented) navigated()
  }
  return (
    <ByokMarkdownText
      resolveLink={href => answerHref(href, { isPage: config.isPage, base: basePath() })}
      onOpenLink={onOpenLink}
    />
  )
}
