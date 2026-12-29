import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { useLocation } from 'react-router'
import { dropError, isRaster, type FileDropKind } from '../lib/fileDrop.ts'
import { notify } from '../lib/notify.ts'
import { formatBytes } from '../lib/formatBytes.ts'
import { Button, Icon, IconButton, Modal } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'

interface DropTarget {
  label: string
  accept: (files: File[]) => void | Promise<void>
}

interface Review {
  target: DropTarget
  files: File[]
}

const dropLabels = () => ({
  import: { title: msg('Import pages'), action: msg('Import'), hint: msg('Drop Markdown or text files'),
    detail: (target: string) => msg('Each file will become a new page in “{target}”.', { target }) },
  insert: { title: msg('Insert files'), action: msg('Upload'), hint: msg('Drop files to insert'),
    detail: (target: string) => msg('Insert these files as images or links in “{target}”.', { target }) },
  attachment: { title: msg('Add attachment'), action: msg('Upload'), hint: msg('Drop a file to attach'),
    detail: (target: string) => msg('Add this file to the attachments of “{target}”.', { target }) },
  cover: { title: msg('Set cover image'), action: msg('Upload'), hint: msg('Drop a cover image'),
    detail: (target: string) => msg('Upload this image and set it as the cover of “{target}”.', { target }) },
})

function isFileDrag(event: DragEvent) {
  return Array.from(event.dataTransfer.types).includes('Files') || event.dataTransfer.files.length > 0
}

// Prevent the browser from opening files dropped outside a supported target.
export function preventFileNavigation(event: DragEvent) {
  if (!event.defaultPrevented && isFileDrag(event)) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'none'
  }
}

export function useFileDrop(kind: FileDropKind, scope: string, actionKey?: string) {
  const location = useLocation()
  const identity = `${location.key}:${scope}`
  const [context, setContext] = useState(identity)
  const [hover, setHover] = useState<HTMLElement | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const { busy, run } = usePendingAction(actionKey)
  const submitted = useRef(false)
  const text = dropLabels()[kind]

  useEffect(() => {
    if (!hover) return
    hover.setAttribute('data-file-hover', '')
    return () => hover.removeAttribute('data-file-hover')
  }, [hover])

  // Navigating back, changing documents or losing write access discards the local files.
  if (context !== identity) {
    setContext(identity)
    setReview(null)
    setHover(null)
  }

  // Capture file drops before the editor's native handlers can enqueue uploads.
  // Leave links, text selections and editor block drags alone.
  const dragProps = (available: boolean, locate?: (target: EventTarget) => HTMLElement | null) => {
    const enabled = available && !busy && !review
    function over(event: DragEvent<HTMLElement>) {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      const target = locate ? locate(event.target) : event.currentTarget
      event.dataTransfer.dropEffect = enabled && target ? 'copy' : 'none'
      setHover(enabled ? target : null)
    }
    return {
      onDragEnterCapture: over,
      onDragOverCapture: over,
      onDragLeaveCapture(event: DragEvent<HTMLElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        const row = event.currentTarget
        setHover(prev => row.contains(prev) ? null : prev)
      },
    }
  }

  const receive = (
    event: DragEvent<HTMLElement>,
    resolve: ((point: { left: number; top: number }) => DropTarget | null) | null,
  ) => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    setHover(null)
    if (!resolve || busy || review) return
    const files = Array.from(event.dataTransfer.files)
    const directory = Array.from(event.dataTransfer.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory)
    const error = dropError(directory ? [] : files, kind)
    if (error) {
      notify.error(error)
      return
    }
    const target = resolve({ left: event.clientX, top: event.clientY })
    if (!target) {
      notify.error(msg('This destination is no longer available.'))
      return
    }
    submitted.current = false
    setReview({ target, files })
  }

  const close = () => setReview(null)
  const submit = () => {
    if (!review || submitted.current) return
    submitted.current = true
    close()
    void run(() => review.target.accept(review.files))
  }
  const ui = (
    <>
      {hover && kind !== 'cover' && kind !== 'attachment' && (
        <div className="fl-file-hint" role="status">
          <Icon name="upload" size={19} />
          <div><strong>{text.hint}</strong><div className="fl-small fl-muted">{kind === 'import' ? msg('Review before importing') : msg('Review before uploading')}</div></div>
        </div>
      )}
      <Modal
        open={!!review}
        title={text.title}
        onClose={close}
        footer={<>
          <Button onClick={close}>{msg('Cancel')}</Button>
          <Button variant="primary" icon="upload" onClick={submit}>{text.action}</Button>
        </>}
      >
        {review && (
          <div className="fl-file-review">
            <p>{text.detail(review.target.label)}</p>
            <ul>
              {review.files.map((file, i) => (
                <li key={i}>
                  <Icon name={isRaster(file) ? 'image' : 'file'} size={17} />
                  <bdi>{file.name}</bdi>
                  <span className="fl-faint">{formatBytes(file.size)}</span>
                  {review.files.length > 1 && (
                    <IconButton
                      icon="close"
                      label={msg('Remove {name}', { name: file.name })}
                      size="sm"
                      onClick={() => setReview({ ...review, files: review.files.filter((_, index) => index !== i) })}
                    />
                  )}
                </li>
              ))}
            </ul>
            <div className="fl-small fl-muted">
              {msg('{count, plural, one {# file} other {# files}} · {size} in total', {
                count: review.files.length,
                size: formatBytes(review.files.reduce((sum, file) => sum + file.size, 0)),
              })}</div>
          </div>
        )}
      </Modal>
    </>
  )
  return { dragProps, receive, ui, hover, busy, run }
}
