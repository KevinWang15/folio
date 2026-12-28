import { msg } from '../i18n/messages.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { attachmentHref } from '../lib/attachments.ts'
import { notify } from '../lib/notify.ts'
import { Button, IconButton, LoadingStatus, MarkdownText, showModalWithToasts } from '../ui/index.ts'
import { presentationSlides } from './documentTools.ts'

export interface DocumentSnapshot {
  title: string
  markdown: string
  shareRef?: string
  coverUrl: string | null
}

function Cover({ page }: { page: DocumentSnapshot }) {
  return page.coverUrl && <img className="fl-output-cover" alt="" src={attachmentHref(page.coverUrl, page.shareRef)} />
}

export function Presentation({ page, close }: { page: DocumentSnapshot; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const slides = useMemo(() => presentationSlides(page.markdown), [page])
  const [index, setIndex] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const go = (delta: number) => setIndex(i => Math.max(0, Math.min(slides.length - 1, i + delta)))
  useLayoutEffect(() => {
    const el = dialog.current!
    const cleanup = showModalWithToasts(el)
    const change = () => setFullscreen(document.fullscreenElement === el.firstElementChild)
    document.addEventListener('fullscreenchange', change)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      cleanup()
      el.close()
    }
  }, [])
  return createPortal(
    <dialog ref={dialog} className="fl-present-shell" aria-label={msg('Presentation')} onCancel={close}
      onKeyDown={e => {
        if (e.altKey || e.ctrlKey || e.metaKey) return
        switch (e.key) {
          case 'ArrowRight': case 'PageDown': go(1); break
          case 'ArrowLeft': case 'PageUp': go(-1); break
          case 'Home': setIndex(0); break
          case 'End': setIndex(slides.length - 1); break
          default: return
        }
        e.preventDefault()
        e.stopPropagation()
      }}>
      <div className="fl-present">
        <header>
          <span>{page.title}</span>
          {document.fullscreenEnabled && <IconButton label={fullscreen ? msg('Exit fullscreen') : msg('Enter fullscreen')}
            icon={fullscreen ? 'collapse' : 'expand'} onClick={() => fullscreen ? document.exitFullscreen() : dialog.current?.firstElementChild?.requestFullscreen()} />}
          <Button variant="ghost" icon="close" onClick={close}>{msg('Exit')}</Button>
        </header>
        <div className="fl-present__page" key={index}>
          <article>
            {index === 0 && <><Cover page={page} /><h1>{page.title}</h1></>}
            <MarkdownText content={slides[index]} resolveUrl={url => attachmentHref(url, page.shareRef)} />
          </article>
        </div>
        <footer>
          <IconButton label={msg('Previous slide')} icon="chevronLeft" disabled={index === 0} onClick={() => go(-1)} />
          <span aria-live="polite">{index + 1} / {slides.length}</span>
          <IconButton label={msg('Next slide')} icon="chevronRight" disabled={index === slides.length - 1} onClick={() => go(1)} />
        </footer>
        <progress aria-label={msg('Presentation progress')} value={index + 1} max={slides.length} />
      </div>
    </dialog>, document.body)
}

// A separate print root avoids printing clipped scroll containers, editor controls or private discussions.
export function PrintDocument({ page, close }: { page: DocumentSnapshot; close: () => void }) {
  const article = useRef<HTMLElement>(null)
  useEffect(() => {
    let cancelled = false
    const images = Array.from(article.current!.querySelectorAll('img'))
    const timeout = window.setTimeout(() => {
      cancelled = true
      notify.error(msg('Images took too long to load. Please try printing again.'))
      close()
    }, 30000)
    void Promise.allSettled([document.fonts.ready, ...images.map(image => image.decode())]).then(results => {
      if (cancelled) return
      clearTimeout(timeout)
      if (results.some(result => result.status === 'rejected')) notify.warning(msg('Some images could not be printed.'))
      window.print()
    })
    window.addEventListener('afterprint', close)
    return () => {
      cancelled = true
      clearTimeout(timeout)
      window.removeEventListener('afterprint', close)
    }
  }, [close])
  return createPortal(<>
    <div className="fl-print-status">
      <LoadingStatus>{msg('Preparing print…')}</LoadingStatus>
      <Button size="sm" variant="ghost" onClick={close}>{msg('Cancel')}</Button>
    </div>
    <article ref={article} className="fl-print">
      <Cover page={page} />
      <h1>{page.title}</h1>
      <MarkdownText content={page.markdown} resolveUrl={url => attachmentHref(url, page.shareRef)} />
    </article>
  </>, document.body)
}
