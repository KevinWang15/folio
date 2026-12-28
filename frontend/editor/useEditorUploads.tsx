import { useCallback, useState, type RefObject } from 'react'
import type { MarkdownEditor, MarkdownEditorAssetUploadSnapshot } from 'markora'
import { ATTACHMENT_FILE_MAX_BYTES, ATTACHMENT_MAX_FILES } from '#shared/attachments.ts'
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
            setUploadAlert(`You can upload at most ${ATTACHMENT_MAX_FILES} files at once.`)
            break
          case 'file-too-large':
            setUploadAlert(`"${name}" exceeds the inline upload size limit (${Math.round(ATTACHMENT_FILE_MAX_BYTES / (1024 * 1024))} MB). Use the Attachments panel for files up to 500 MB.`)
            break
          default:
            setUploadAlert(event.upload.error.message || `Could not upload "${name}".`)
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
          <Button size="sm" variant="ghost" onClick={() => setUploadAlert(null)}>Dismiss</Button>
        </div>
      )}

      {activeUploads.map(item => (
        <div
          key={item.id}
          className={cx('fl-upload-status', item.status === 'failed' && 'fl-upload-status--failed')}
          role={item.status === 'failed' ? 'alert' : 'status'}
        >
          {item.status === 'uploading' ? <span className="fl-spinner" aria-hidden="true" /> : <Icon name="alert" size={14} />}
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.status === 'uploading'
              ? `Uploading ${item.file.name || 'file'}${typeof item.progress === 'number' ? ` (${Math.round(item.progress * 100)}%)` : '…'}`
              : `Upload failed: ${item.file.name || 'file'}${item.error?.message ? ` — ${item.error.message}` : ''}`}
          </span>
          {item.status === 'uploading' ? (
            <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>Cancel</Button>
          ) : (
            <>
              <Button size="sm" onClick={() => editorRef.current?.assets.retry(item.id)}>Retry</Button>
              <Button size="sm" variant="ghost" onClick={() => editorRef.current?.assets.cancel(item.id)}>Dismiss</Button>
            </>
          )}
        </div>
      ))}
    </>
  )
  return { watchUploads, uploadStatus, hasUploads: activeUploads.length > 0 }
}
