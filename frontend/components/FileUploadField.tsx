import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_MAX_BYTES,
  formatAttachmentSize,
  type AttachmentKind,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { ApiError, isAbortError } from '../api.ts'
import { uploadAttachment } from '../lib/attachments.ts'
import { cx } from '../lib/utils.ts'
import { useFileDrop } from './useFileDrop.tsx'
import { Alert, Button, Icon } from '../ui/index.ts'

interface ActiveTransfer {
  filename: string
  loadedBytes: number
  totalBytes: number
  percent: number
  phase: 'uploading' | 'finishing'
}

interface FileUploadFieldProps {
  /** Upload target document (optional for standalone uploads). */
  documentId: string
  destination: string
  shareRef?: string
  /** Optional kind hint (`image` enforces 10 MB raster cap; omit for arbitrary files up to 500 MB). */
  kind?: Exclude<AttachmentKind, 'avatar'>
  /** File input accept string (e.g. `image/png,image/jpeg,...`). */
  accept?: string
  /** Prompt label shown in the dropzone. */
  prompt?: string
  /** Helper caption shown below the prompt. */
  hint?: string
  /** Compact variant for narrow side rails. */
  compact?: boolean
  disabled?: boolean
  onUploaded: (uploaded: UploadedAttachment) => void | Promise<void>
  onUploadingChange?: (uploading: boolean) => void
}

/**
 * Reusable drag-and-drop & click-to-browse uploader supporting files up to 500 MB (10 MB for
 * raster images) with live XHR byte progress, cancellation, and `data-file-dropzone` isolation.
 */
export function FileUploadField({
  documentId,
  destination,
  shareRef,
  kind,
  accept,
  prompt = msg('Drop a file here or click to upload'),
  hint,
  compact = false,
  disabled = false,
  onUploaded,
  onUploadingChange,
}: FileUploadFieldProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const onUploadedRef = useRef(onUploaded)
  const onUploadingChangeRef = useRef(onUploadingChange)

  const [transfer, setTransfer] = useState<ActiveTransfer | null>(null)
  const drop = useFileDrop(kind === 'image' ? 'cover' : 'attachment', `${documentId}:${disabled}`)
  const [error, setError] = useState<string | null>(null)

  const maxBytes = kind === 'image' ? ATTACHMENT_IMAGE_MAX_BYTES : ATTACHMENT_MAX_BYTES
  const resolvedHint = hint ?? (kind === 'image'
    ? msg('PNG, JPEG, WebP, GIF, or AVIF · up to 10 MB')
    : msg('Interactive HTML, PDF, video, archive, or any file · up to 500 MB'))

  useEffect(() => {
    onUploadedRef.current = onUploaded
    onUploadingChangeRef.current = onUploadingChange
  })

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
    onUploadingChangeRef.current?.(false)
  }, [])

  const startUpload = (file: File | undefined) => {
    if (!file || abortRef.current || transfer !== null || disabled) return
    if (file.size === 0) {
      setError(msg('Selected file is empty.'))
      return
    }
    if (file.size > maxBytes) {
      setError(`"${file.name}" (${formatAttachmentSize(file.size)}) exceeds the ${formatAttachmentSize(maxBytes)} limit.`)
      return
    }

    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    onUploadingChangeRef.current?.(true)
    setTransfer({
      filename: file.name || 'file',
      loadedBytes: 0,
      totalBytes: file.size,
      percent: 0,
      phase: 'uploading',
    })

    void uploadAttachment(file, {
      kind,
      documentId,
      shareRef,
      signal: controller.signal,
      onProgress: ratio => {
        const clamped = Math.min(1, Math.max(0, ratio))
        setTransfer(curr => curr ? {
          ...curr,
          loadedBytes: Math.round(clamped * curr.totalBytes),
          percent: clamped >= 1 ? 100 : Math.min(99, Math.round(clamped * 100)),
          phase: clamped >= 1 ? 'finishing' : 'uploading',
        } : null)
      },
    })
      .then(uploaded => {
        if (abortRef.current !== controller) return
        return onUploadedRef.current(uploaded)
      })
      .catch((err: unknown) => {
        if (abortRef.current !== controller || isAbortError(err)) return
        setError(err instanceof ApiError ? err.message : (err instanceof Error ? err.message : msg('Upload failed.')))
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null
          setTransfer(null)
          onUploadingChangeRef.current?.(false)
        }
        if (fileInputRef.current) fileInputRef.current.value = ''
      })
  }

  const cancelUpload = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setTransfer(null)
    onUploadingChangeRef.current?.(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    startUpload(event.target.files?.[0])
  }

  return (
    <div className="fl-upload-field-wrap">
      <input
        ref={fileInputRef}
        type="file"
        accept={accept}
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled || transfer !== null}
        onChange={onInputChange}
        className="fl-sr-only"
      />

      <div
        data-file-dropzone=""
        {...drop.dragProps(!disabled && !transfer)}
        onDropCapture={event => drop.receive(event, disabled || transfer ? null : () => ({
          label: destination,
          accept: files => startUpload(files[0]),
        }))}
        className={cx(
          'fl-upload-field',
          compact && 'fl-upload-field--compact',
          drop.hover && 'is-dragging',
          transfer !== null && 'is-uploading',
        )}
      >
        {transfer !== null ? (
          <div className="fl-upload-field__progress-box">
            <div className="fl-upload-field__progress-head">
              <span className="fl-spinner" aria-hidden="true" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="fl-upload-field__name" title={transfer.filename}>
                  {transfer.phase === 'finishing' ? msg('Saving {filename}…', { filename: transfer.filename }) : transfer.filename}
                </div>
                <div className="fl-upload-field__meta">
                  {formatAttachmentSize(transfer.loadedBytes)} / {formatAttachmentSize(transfer.totalBytes)} · {transfer.percent}%
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={cancelUpload}>{msg('Cancel')}</Button>
            </div>
            <div
              role="progressbar"
              aria-label={msg('Uploading {filename}', { filename: transfer.filename })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={transfer.percent}
              className="fl-upload-field__bar"
            >
              <div
                className="fl-upload-field__bar-fill"
                style={{ width: `${transfer.phase === 'finishing' ? 100 : Math.max(2, transfer.percent)}%` }}
              />
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            className="fl-upload-field__trigger"
          >
            <Icon name="upload" size={compact ? 16 : 18} />
            <span className="fl-upload-field__text">
              <span className="fl-upload-field__prompt">{drop.hover ? msg('Drop to review') : prompt}</span>
              <span className="fl-upload-field__hint">{resolvedHint}</span>
            </span>
          </button>
        )}
      </div>

      {drop.ui}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  )
}
