import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useState } from 'react'
import { attachmentHref } from '../lib/attachments.ts'
import { notify } from '../lib/notify.ts'
import {
  docVersionsPath,
  type DocumentVersionDetail,
  type DocumentVersionSummary,
  type VersionDiffResponse,
} from '#shared/documents.ts'
import { api } from '../api.ts'
import { formatDateTime } from '../lib/utils.ts'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { Alert, Badge, Button, Field, MarkdownText, Modal } from '../ui/index.ts'

export function VersionPreview({ markdown, shareRef }: { markdown: string; shareRef?: string }) {
  return <MarkdownText content={markdown} resolveUrl={url => attachmentHref(url, shareRef)} />
}

export function VersionHistoryDrawer({
  open,
  onClose,
  documentId,
  canSave,
  shareRef,
  canWrite,
  canRestore,
  onRestored,
}: {
  open: boolean
  onClose: () => void
  documentId: string
  canSave: boolean
  shareRef?: string
  canWrite: boolean
  canRestore: boolean
  onRestored: () => void
}) {
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [compareToId, setCompareToId] = useState<string>('')
  const [diff, setDiff] = useState<VersionDiffResponse | null>(null)
  const [previewDoc, setPreviewDoc] = useState<DocumentVersionDetail | null>(null)
  const [showChanges, setShowChanges] = useState(true)
  const [restoring, setRestoring] = useState(false)
  const [drawerError, setDrawerError] = useState<string | null>(null)

  const loadVersions = useCallback(async (signal?: AbortSignal) => {
    if (!open) return
    setDrawerError(null)
    try {
      const res = await api<{ versions: DocumentVersionSummary[] }>(docVersionsPath(documentId), {
        shareRef,
        signal,
      })
      if (signal?.aborted) return
      setVersions(res.versions)
      setSelectedId(prev => (prev && res.versions.some(v => v.id === prev) ? prev : res.versions[0]?.id ?? null))
    } catch (err) {
      if (!signal?.aborted) {
        setDrawerError(err instanceof Error ? err.message : msg('Could not load version history.'))
      }
    }
  }, [open, documentId, shareRef])

  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void loadVersions(abort.signal) })
    return () => abort.abort()
  }, [open, loadVersions])

  useEffect(() => {
    if (!open || !selectedId) return
    const abort = new AbortController()
    if (showChanges) {
      const qs = new URLSearchParams({ from: selectedId })
      if (compareToId && compareToId !== selectedId) qs.set('to', compareToId)
      void api<VersionDiffResponse>(`${docVersionsPath(documentId)}/diff?${qs.toString()}`, {
        shareRef,
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setDiff(res) })
        .catch(() => { if (!abort.signal.aborted) setDiff(null) })
    } else {
      void api<DocumentVersionDetail>(`${docVersionsPath(documentId)}/${encodeURIComponent(selectedId)}`, {
        shareRef,
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setPreviewDoc(res) })
        .catch(() => { if (!abort.signal.aborted) setPreviewDoc(null) })
    }
    return () => abort.abort()
  }, [open, documentId, selectedId, compareToId, showChanges, shareRef])

  const restoreSelected = async () => {
    if (!selectedId) return
    setRestoring(true)
    setDrawerError(null)
    try {
      await api(`${docVersionsPath(documentId)}/${selectedId}/restore`, { method: 'POST', shareRef })
      onClose()
      notify.success(msg('Restored document version'))
      onRestored()
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : msg('Failed to restore version'))
    } finally {
      setRestoring(false)
    }
  }

  const selectedVersion = versions.find(v => v.id === selectedId) ?? null
  const compareTarget = versions.find(v => v.id === compareToId) ?? null

  return (
    <Modal open={open} onClose={onClose} title={msg('Version History & Diff')} variant="drawer">
      {drawerError && <Alert tone="danger">{drawerError}</Alert>}

      {canWrite && (
        <div className="fl-card">
          <SaveVersionForm documentId={documentId} shareRef={shareRef} canSave={canSave}
            onSaved={async version => { setSelectedId(version.id); await loadVersions() }} />
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '0.84rem' }}>{msg('Revisions ({count})', { count: versions.length })}</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {showChanges && versions.length > 1 && (
              <select
                aria-label={msg('Compare against version')}
                className="fl-select fl-select--sm"
                value={compareToId}
                onChange={e => setCompareToId(e.target.value)}
              >
                <option value="">{msg('vs Current draft')}</option>
                {versions.filter(v => v.id !== selectedId).map(v => (
                  <option key={v.id} value={v.id}>{msg('vs v')}{v.versionNumber}{v.label ? ` (${v.label})` : ''}</option>
                ))}
              </select>
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8rem' }}>
              <input type="checkbox" checked={showChanges} onChange={e => setShowChanges(e.target.checked)} />
              {msg('Diff')}</label>
          </div>
        </div>
        <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {versions.map(v => (
            <button
              key={v.id}
              type="button"
              onClick={() => {
                setSelectedId(v.id)
                if (compareToId === v.id) setCompareToId('')
              }}
              className="fl-card"
              style={{
                textAlign: 'left',
                padding: '9px 11px',
                cursor: 'pointer',
                borderColor: v.id === selectedId ? 'var(--fl-accent)' : 'var(--fl-border)',
                background: v.id === selectedId ? 'var(--fl-accent-soft)' : 'var(--fl-bg-elevated)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Badge tone={v.isNamed ? 'accent' : 'neutral'}>v{v.versionNumber}</Badge>
                  <strong style={{ fontSize: '0.84rem' }}>{v.label ?? v.changeSummary ?? msg('Auto snapshot')}</strong>
                </div>
                <span className="fl-faint" style={{ fontSize: '0.74rem' }}>{formatDateTime(v.createdAt)}</span>
              </div>
              <div className="fl-muted" style={{ fontSize: '0.76rem', marginTop: 4 }}>
                {v.createdByName} · {v.wordCount} {msg('words')}</div>
            </button>
          ))}
        </div>
      </div>

      {selectedVersion && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '0.83rem' }}>
                {showChanges
                  ? `Diff: v${selectedVersion.versionNumber} → ${compareTarget ? `v${compareTarget.versionNumber}` : msg('Current')}`
                  : msg('Snapshot preview: v{versionNumber}', { versionNumber: selectedVersion.versionNumber })}
              </strong>
              {showChanges && diff && (
                <>
                  <Badge tone="success">+{diff.additions}</Badge>
                  <Badge tone="danger">-{diff.deletions}</Badge>
                </>
              )}
            </div>
            {canRestore && (
              <Button size="sm" variant="primary" icon="refresh" busy={restoring} onClick={() => restoreSelected()}>
                {msg('Restore v')}{selectedVersion.versionNumber}
              </Button>
            )}
          </div>

          {showChanges && diff ? (
            <div className="fl-diff" style={{ maxHeight: 320 }}>
              {diff.lines.length === 0 ? (
                <div className="fl-muted fl-small" style={{ padding: 12 }}>{msg('No differences between these revisions.')}</div>
              ) : (
                diff.lines.map((line, i) => (
                  <div
                    key={i}
                    className={`fl-diff__line ${line.type !== 'context' ? `fl-diff__line--${line.type}` : ''}`}
                  >
                    <span className="fl-diff__ln">{line.oldLine ?? ''}</span>
                    <span className="fl-diff__ln">{line.newLine ?? ''}</span>
                    <span className="fl-diff__sigil">{line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}</span>
                    <span>{line.content}</span>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="fl-card" style={{ maxHeight: 340, overflowY: 'auto' }}>
              {previewDoc
                ? <VersionPreview markdown={previewDoc.markdown} shareRef={shareRef} />
                : <span className="fl-muted fl-small">{msg('Loading preview…')}</span>}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

export function SaveVersionForm({ documentId, shareRef, canSave, onSaved }: {
  documentId: string
  shareRef?: string
  canSave: boolean
  onSaved: (version: DocumentVersionSummary) => void | Promise<void>
}) {
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const { onSubmit, busy } = usePendingForm(async () => {
    if (!canSave || !label.trim()) return
    const created = await api<DocumentVersionSummary>(docVersionsPath(documentId), {
      method: 'POST', shareRef, body: { label: label.trim(), description: description.trim() || undefined },
    })
    setLabel('')
    setDescription('')
    notify.success(msg('Version saved'))
    await onSaved(created)
  }, 'save-version:' + documentId)
  return (
    <form className="fl-stack" onSubmit={onSubmit}>
      <Field label={msg('Version name')}>
        <input className="fl-input" placeholder={msg('Design review')} maxLength={120} required
          value={label} disabled={busy} onChange={e => setLabel(e.target.value)} />
      </Field>
      <Field label={msg('Notes (optional)')}>
        <input className="fl-input" placeholder={msg('What changed?')} maxLength={500}
          value={description} disabled={busy} onChange={e => setDescription(e.target.value)} />
      </Field>
      {!canSave && <p className="fl-small fl-muted" role="status">{msg('Wait for the document to finish syncing before saving a version.')}</p>}
      <div className="fl-btn-row">
        <Button type="submit" variant="primary" busy={busy} disabled={!label.trim() || !canSave}>{msg('Save version')}</Button>
      </div>
    </form>
  )
}
