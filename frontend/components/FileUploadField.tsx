import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_MAX_BYTES,
  type AttachmentKind,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { errorMessage, isAbortError } from '../api.ts'
import { uploadAttachment } from '../lib/attachments.ts'
import { dropError } from '../lib/fileDrop.ts'
import { formatBytes } from '../lib/formatBytes.ts'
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
  /** The document the file is uploaded to. */
  documentId: string
  destination: string
  shareRef?: string
  /** `image` takes raster images up to ATTACHMENT_IMAGE_MAX_BYTES; without it, any file up to ATTACHMENT_MAX_BYTES. */
  kind?: Exclude<AttachmentKind, 'avatar'>
  /** File input accept string (e.g. `image/png,image/jpeg,...`). */
  accept?: string
  /** Prompt label shown in the dropzone. */
  prompt?: string
  /** Compact variant for narrow side rails. */
  compact?: boolean
  disabled?: boolean
  onUploaded: (uploaded: UploadedAttachment) => void | Promise<void>
}

/**
 * Drag-and-drop and click-to-browse uploader with live byte progress, cancellation, and
 * `data-file-dropzone` isolation. Files are checked as dropped files are (`dropError`).
 */
export function FileUploadField({
  documentId,
  destination,
  shareRef,
  kind,
  accept,
  prompt = msg('Drop a file here or click to upload'),
  compact = false,
  disabled = false,
  onUploaded,
}: FileUploadFieldProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const onUploadedRef = useRef(onUploaded)

  const [transfer, setTransfer] = useState<ActiveTransfer | null>(null)
  const dropKind = kind === 'image' ? 'cover' : 'attachment'
  const drop = useFileDrop(dropKind, `${documentId}:${disabled}`)
  const [error, setError] = useState<string | null>(null)

  const hint = kind === 'image'
    ? msg('PNG, JPEG, WebP, GIF, or AVIF · up to {limit}', { limit: formatBytes(ATTACHMENT_IMAGE_MAX_BYTES) })
    : msg('Interactive HTML, PDF, video, archive, or any file · up to {limit}', { limit: formatBytes(ATTACHMENT_MAX_BYTES) })

  useEffect(() => {
    onUploadedRef.current = onUploaded
  })

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  const startUpload = (file: File | undefined) => {
    if (!file || abortRef.current || transfer !== null || disabled) return
    const problem = dropError([file], dropKind)
    if (problem) {
      setError(problem)
      return
    }

    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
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
        setError(errorMessage(err, msg('Upload failed.')))
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null
          setTransfer(null)
        }
        if (fileInputRef.current) fileInputRef.current.value = ''
      })
  }

  const cancelUpload = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setTransfer(null)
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
              <div className="fl-grow">
                <div className="fl-upload-field__name" title={transfer.filename}>
                  {transfer.phase === 'finishing' ? msg('Saving {filename}…', { filename: transfer.filename }) : transfer.filename}
                </div>
                <div className="fl-upload-field__meta">
                  {formatBytes(transfer.loadedBytes)} / {formatBytes(transfer.totalBytes)} · {transfer.percent}%
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={cancelUpload}>{msg('Cancel')}</Button>
            </div>
            <div
              role="progressbar"
              aria-label={msg('Uploading {fileName}…', { fileName: transfer.filename })}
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
              <span className="fl-upload-field__hint">{hint}</span>
            </span>
          </button>
        )}
      </div>

      {drop.ui}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  )
}
