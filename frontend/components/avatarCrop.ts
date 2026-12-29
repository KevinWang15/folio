import { msg } from '../i18n/messages.ts'
import type { Area } from 'react-easy-crop'
import { AVATAR_DIMENSION } from '#shared/attachments.ts'

/**
 * Reads an image File as a `data:` URL so the cropper previews cleanly under strict CSP
 * without requiring temporary `blob:` object URLs.
 */
export function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error(msg('Could not read image file')))
    }
    reader.onerror = () => reject(reader.error ?? new Error(msg('Could not read image file')))
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(msg('Could not decode image')))
    image.src = src
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob), mimeType, quality))
}

function normalizedAvatarFilename(originalName: string | undefined, mimeType: string): string {
  const ext = mimeType === 'image/webp' ? '.webp' : '.png'
  const stem = (originalName ?? 'avatar').replace(/\.[^.]+$/, '').trim() || 'avatar'
  return `${stem}${ext}`
}

/**
 * Renders the cropped selection (`croppedAreaPixels` + optional `rotation` degrees) onto a
 * square canvas of `AVATAR_DIMENSION` pixels and exports a WebP (or PNG fallback) File ready for avatar upload.
 */
export async function renderCroppedAvatarFile(
  imageSrc: string,
  croppedAreaPixels: Area,
  rotation = 0,
  originalFilename?: string,
): Promise<File> {
  const image = await loadImage(imageSrc)
  const out = document.createElement('canvas')
  out.width = AVATAR_DIMENSION
  out.height = AVATAR_DIMENSION
  const outCtx = out.getContext('2d')
  if (!outCtx) throw new Error(msg('Canvas 2D context unavailable'))
  outCtx.imageSmoothingEnabled = true
  outCtx.imageSmoothingQuality = 'high'

  const normalizedRotation = ((rotation % 360) + 360) % 360
  if (normalizedRotation === 0) {
    outCtx.drawImage(
      image,
      croppedAreaPixels.x,
      croppedAreaPixels.y,
      croppedAreaPixels.width,
      croppedAreaPixels.height,
      0,
      0,
      AVATAR_DIMENSION,
      AVATAR_DIMENSION,
    )
  } else {
    const rad = (normalizedRotation * Math.PI) / 180
    const sin = Math.abs(Math.sin(rad))
    const cos = Math.abs(Math.cos(rad))
    const rotated = document.createElement('canvas')
    rotated.width = Math.max(1, Math.round(image.naturalWidth * cos + image.naturalHeight * sin))
    rotated.height = Math.max(1, Math.round(image.naturalWidth * sin + image.naturalHeight * cos))
    const rotCtx = rotated.getContext('2d')
    if (!rotCtx) throw new Error(msg('Canvas 2D context unavailable'))

    rotCtx.translate(rotated.width / 2, rotated.height / 2)
    rotCtx.rotate(rad)
    rotCtx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2)

    outCtx.drawImage(
      rotated,
      croppedAreaPixels.x,
      croppedAreaPixels.y,
      croppedAreaPixels.width,
      croppedAreaPixels.height,
      0,
      0,
      AVATAR_DIMENSION,
      AVATAR_DIMENSION,
    )
  }

  let blob = await canvasToBlob(out, 'image/webp', 0.92)
  if (!blob || blob.type !== 'image/webp') {
    blob = await canvasToBlob(out, 'image/png')
  }
  if (!blob) throw new Error(msg('Failed to encode cropped avatar'))

  return new File([blob], normalizedAvatarFilename(originalFilename, blob.type), { type: blob.type })
}
