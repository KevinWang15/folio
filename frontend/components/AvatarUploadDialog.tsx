import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import Cropper, { type Area, type Point } from 'react-easy-crop'
import 'react-easy-crop/react-easy-crop.css'
import {
  ATTACHMENT_IMAGE_ACCEPT,
  AVATAR_DIMENSION,
  AVATAR_UPLOAD_MAX_BYTES,
} from '#shared/attachments.ts'
import { errorMessage } from '../api.ts'
import { removeGroupAvatar, removeUserAvatar, uploadGroupAvatar, uploadUserAvatar } from '../lib/attachments.ts'
import { isRaster } from '../lib/fileDrop.ts'
import { notify } from '../lib/notify.ts'
import { formatBytes } from '../lib/formatBytes.ts'
import { cx } from '../lib/utils.ts'
import { Alert, Button, Icon, Modal } from '../ui/index.ts'
import { readImageAsDataUrl, renderCroppedAvatarFile } from './avatarCrop.ts'

const MIN_ZOOM = 1
const MAX_ZOOM = 3

interface AvatarUploadDialogProps {
  open: boolean
  onClose: () => void
  currentAvatar?: string
  onSaved: (avatar: string | undefined) => void
  /** When set, edits a group's square avatar instead of the signed-in user's circular avatar. */
  group?: { id: string; name: string }
}

/**
 * Two-step avatar uploader modal for the signed-in user (circular crop) or a group (square crop):
 *   1. Pick, drag-and-drop, or paste a raster image (or remove the current avatar).
 *   2. Pan, zoom, and rotate in `react-easy-crop`, then upload the square `AVATAR_DIMENSION` image for server-side
 *      WebP normalization.
 */
export function AvatarUploadDialog({ open, onClose, currentAvatar, onSaved, group }: AvatarUploadDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [imageSrc, setImageSrc] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string>('avatar')
  const [crop, setCrop] = useState<Point>({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(MIN_ZOOM)
  const [rotation, setRotation] = useState(0)
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)

  const reset = useCallback(() => {
    setImageSrc(null)
    setFileName('avatar')
    setCrop({ x: 0, y: 0 })
    setZoom(MIN_ZOOM)
    setRotation(0)
    setCroppedAreaPixels(null)
    setDragging(false)
    setError(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const handleClose = useCallback(() => {
    reset()
    onClose()
  }, [reset, onClose])

  const loadFile = useCallback((file: File | undefined) => {
    if (!file) return
    if (file.type && !isRaster(file)) {
      setError(msg('Please choose a PNG, JPEG, WebP, GIF, or AVIF image.'))
      return
    }
    if (file.size > AVATAR_UPLOAD_MAX_BYTES) {
      setError(msg('Avatar image must be {limit} or smaller.', { limit: formatBytes(AVATAR_UPLOAD_MAX_BYTES) }))
      return
    }
    setError(null)
    void readImageAsDataUrl(file).then(
      dataUrl => {
        setImageSrc(dataUrl)
        setFileName(file.name || 'avatar')
        setCrop({ x: 0, y: 0 })
        setZoom(MIN_ZOOM)
        setRotation(0)
        setCroppedAreaPixels(null)
      },
      () => setError(msg('Could not read the selected image file.')),
    )
  }, [])

  const openFilePicker = () => {
    if (saving || removing) return
    if (fileInputRef.current) fileInputRef.current.value = ''
    fileInputRef.current?.click()
  }

  const onDragOver = (event: DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragging) setDragging(true)
  }

  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false)
    }
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (saving || removing) return
    loadFile(event.dataTransfer.files[0])
  }

  useEffect(() => {
    if (!open) return
    const onWindowPaste = (event: globalThis.ClipboardEvent) => {
      if (saving || removing) return
      const items = event.clipboardData?.items
      if (!items) return
      const imageItem = [...items].find(item => item.type.startsWith('image/'))
      const file = imageItem?.getAsFile()
      if (file) {
        event.preventDefault()
        loadFile(file)
      }
    }
    window.addEventListener('paste', onWindowPaste)
    return () => window.removeEventListener('paste', onWindowPaste)
  }, [open, saving, removing, loadFile])

  const handleSave = async () => {
    if (!imageSrc || !croppedAreaPixels || saving || removing) return
    setSaving(true)
    setError(null)
    try {
      const croppedFile = await renderCroppedAvatarFile(imageSrc, croppedAreaPixels, rotation, fileName)
      const { avatar } = group ? await uploadGroupAvatar(group.id, croppedFile) : await uploadUserAvatar(croppedFile)
      onSaved(avatar)
      notify.success(group ? msg('Updated avatar for {name}', { name: group.name }) : msg('Profile avatar updated'))
      reset()
      onClose()
    } catch (err) {
      setError(errorMessage(err, msg('Failed to save avatar.')))
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async () => {
    if (saving || removing) return
    setRemoving(true)
    setError(null)
    try {
      if (group) await removeGroupAvatar(group.id)
      else await removeUserAvatar()
      onSaved(undefined)
      notify.success(group ? msg('Removed avatar for {name}', { name: group.name }) : msg('Profile avatar removed'))
      reset()
      onClose()
    } catch (err) {
      setError(errorMessage(err, msg('Failed to remove avatar.')))
    } finally {
      setRemoving(false)
    }
  }

  const busy = saving || removing
  const title = group
    ? (imageSrc ? msg('Crop avatar — {name}', { name: group.name }) : msg('Group avatar — {name}', { name: group.name }))
    : (imageSrc ? msg('Crop profile avatar') : msg('Profile avatar'))

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={title}
      footer={
        <>
          {!imageSrc && currentAvatar && (
            <Button
              variant="danger"
              icon="trash"
              disabled={busy}
              busy={removing}
              onClick={() => handleRemove()}
              className="fl-push-start"
            >
              {msg('Remove')}</Button>
          )}
          <Button disabled={busy} onClick={handleClose}>{msg('Cancel')}</Button>
          {imageSrc && (
            <Button
              variant="primary"
              icon="check"
              disabled={busy || !croppedAreaPixels}
              busy={saving}
              onClick={() => handleSave()}
            >
              {msg('Save avatar')}</Button>
          )}
        </>
      }
    >
      <div
        className="fl-avatar-dialog"
        data-file-dropzone=""
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ATTACHMENT_IMAGE_ACCEPT}
          onChange={event => loadFile(event.target.files?.[0])}
          className="fl-sr-only"
          aria-label={msg('Choose avatar image')}
        />

        {!imageSrc ? (
          <button
            type="button"
            disabled={busy}
            onClick={openFilePicker}
            className={cx('fl-avatar-dropzone', dragging && 'is-dragging')}
          >
            <span className="fl-avatar-dropzone__icon">
              <Icon name="upload" size={22} />
            </span>
            <span className="fl-avatar-dropzone__title">
              {dragging ? msg('Drop image to crop') : msg('Click to choose, drag & drop, or paste an image')}
            </span>
            <span className="fl-avatar-dropzone__hint">
              {msg('PNG, JPEG, WebP, GIF, or AVIF · up to {limit} · normalized to {size}×{size} WebP', {
                limit: formatBytes(AVATAR_UPLOAD_MAX_BYTES),
                size: AVATAR_DIMENSION,
              })}</span>
          </button>
        ) : (
          <div className="fl-avatar-crop">
            <div className="fl-avatar-crop__stage">
              <Cropper
                image={imageSrc}
                crop={crop}
                zoom={zoom}
                rotation={rotation}
                aspect={1}
                cropShape={group ? 'rect' : 'round'}
                showGrid={false}
                disableAutomaticStylesInjection
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}
                zoomSpeed={0.4}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onRotationChange={setRotation}
                onCropComplete={(_area, pixels) => setCroppedAreaPixels(pixels)}
              />
            </div>

            <div className="fl-avatar-crop__zoom">
              <Icon name="zoomOut" size={15} />
              <input
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.05}
                value={zoom}
                disabled={busy}
                onChange={event => setZoom(Number(event.target.value))}
                aria-label={msg('Zoom avatar')}
                className="fl-grow"
              />
              <Icon name="zoomIn" size={15} />
            </div>

            <div className="fl-avatar-crop__actions">
              <Button size="sm" icon="rotateCw" disabled={busy} onClick={() => setRotation(r => (r + 90) % 360)}>
                {msg('Rotate 90°')}</Button>
              <Button size="sm" icon="upload" disabled={busy} onClick={openFilePicker}>
                {msg('Choose another')}</Button>
            </div>
          </div>
        )}

        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  )
}
