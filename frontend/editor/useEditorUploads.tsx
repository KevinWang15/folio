import { msg } from '../i18n/messages.ts'
import { useCallback, useState, type RefObject } from 'react'
import type { MarkdownEditor, MarkdownEditorAssetUploadSnapshot } from 'markora'
import { ATTACHMENT_FILE_MAX_BYTES, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES } from '#shared/attachments.ts'
import { formatBytes } from '../lib/formatBytes.ts'
import { cx } from '../lib/utils.ts'
import { Button, Icon } from '../ui/index.ts'

export function useEditorUploads(editorRef: RefObject<MarkdownEditor | null>) {
  const [activeUploads, setActiveUploads] = useState<readonly MarkdownEditorAssetUploadSnapshot[]>([])
  const [uploadAlert, setUploadAlert] = useState<string | null>(null)
  const watchUploads = useCallback((editor: MarkdownEditor) =>
    editor.subscribe('asset', event => {
      const uploads = editor.assets.getUploads().filter(item => item.status === 'uploading' || item.status === 'failed')
      setActiveUploads(uploads)
      if (event.reason === 'started' || event.reason === 'retried' || event.reason === 'completed') {
        setUploadAlert(null)
      } else if (event.reason === 'rejected' && event.upload.error) {
        const name = event.upload.file.name || 'file'
        switch (event.upload.error.code) {
          case 'too-many-files':
            setUploadAlert(msg('You can upload at most {ATTACHMENT_MAX_FILES} files at once.', { ATTACHMENT_MAX_FILES }))
            break
          case 'file-too-large':
            setUploadAlert(msg('“{name}” exceeds the inline upload limit of {limit}. Use the Attachments panel for files up to {max}.', {
              name, limit: formatBytes(ATTACHMENT_FILE_MAX_BYTES), max: formatBytes(ATTACHMENT_MAX_BYTES),
            }))
            break
          default:
            setUploadAlert(event.upload.error.message || msg('Could not upload “{name}”.', { name }))
            break
        }
      }
    }), [])

  const uploadStatus = (
    <>
      {uploadAlert && (
        <div className="fl-upload-status fl-upload-status--failed" role="alert">
          <Icon name="alert" size={14} />
          <span>{uploadAlert}</span>
          <Button size="sm" variant="ghost" onClick={() => setUploadAlert(null)}>{msg('Dismiss')}</Button>
        </div>
      )}

      {activeUploads.map(item => (
        <div
          key={item.id}
          className={cx('fl-upload-status', item.status === 'failed' && 'fl-upload-status--failed')}
          role={item.status === 'failed' ? 'alert' : 'status'}
        >
          {item.status === 'uploading' ? <span className="fl-spinner" aria-hidden="true" /> : <Icon name="alert" size={14} />}
          <span className="fl-grow fl-truncate">
            {item.status === 'uploading'
              ? msg('Uploading {value}{value2}', { value: item.file.name || 'file', value2: typeof item.progress === 'number' ? ` (${Math.round(item.progress * 100)}%)` : '…' })
              : msg('Upload failed: {value}{value2}', { value: item.file.name || 'file', value2: item.error?.message ? ` — ${item.error.message}` : '' })}
          </span>
          {item.status === 'uploading' ? (
            <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>{msg('Cancel')}</Button>
          ) : (
            <>
              <Button size="sm" onClick={() => editorRef.current?.assets.retry(item.id)}>{msg('Retry')}</Button>
              <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>{msg('Dismiss')}</Button>
            </>
          )}
        </div>
      ))}
    </>
  )
  return { watchUploads, uploadStatus, hasUploads: activeUploads.length > 0 }
}
