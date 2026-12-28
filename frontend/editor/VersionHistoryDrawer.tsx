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
import { diffHunks } from './versionDiff.ts'
import { cx, formatDateTime } from '../lib/utils.ts'
import { usePendingForm } from '../ui/usePendingAction.ts'
import { Alert, Badge, Button, Field, LoadingStatus, MarkdownText, Modal, Segmented } from '../ui/index.ts'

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
  const [versions, setVersions] = useState<DocumentVersionSummary[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [compareToId, setCompareToId] = useState<string>('')
  const [diff, setDiff] = useState<{ key: string; data: VersionDiffResponse | null }>()
  const [previewDoc, setPreviewDoc] = useState<DocumentVersionDetail | null>(null)
  const [view, setView] = useState<'changes' | 'preview'>('changes')
  const [saving, setSaving] = useState(false)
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

  const diffKey = `${selectedId}:${compareToId}`
  useEffect(() => {
    if (!open || !selectedId) return
    const abort = new AbortController()
    if (view === 'changes') {
      const qs = new URLSearchParams({ from: selectedId })
      if (compareToId && compareToId !== selectedId) qs.set('to', compareToId)
      void api<VersionDiffResponse>(`${docVersionsPath(documentId)}/diff?${qs.toString()}`, {
        shareRef,
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setDiff({ key: diffKey, data: res }) })
        .catch(() => { if (!abort.signal.aborted) setDiff({ key: diffKey, data: null }) })
    } else {
      void api<DocumentVersionDetail>(`${docVersionsPath(documentId)}/${encodeURIComponent(selectedId)}`, {
        shareRef,
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setPreviewDoc(res) })
        .catch(() => { if (!abort.signal.aborted) setPreviewDoc(null) })
    }
    return () => abort.abort()
  }, [open, documentId, selectedId, compareToId, view, shareRef, diffKey])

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

  const selected = versions?.find(v => v.id === selectedId) ?? null
  const compareTarget = versions?.find(v => v.id === compareToId) ?? null
  const currentDiff = diff?.key === diffKey ? diff.data : undefined
  const unchanged = !!currentDiff && currentDiff.additions === 0 && currentDiff.deletions === 0
  const versionName = (v: DocumentVersionSummary) => v.label ?? v.changeSummary ?? msg('Auto snapshot')

  return (
    <Modal open={open} onClose={onClose} title={msg('Version history')} variant="drawer">
      {drawerError && <Alert tone="danger">{drawerError}</Alert>}

      {canWrite && (saving
        ? <div className="fl-card">
          <SaveVersionForm documentId={documentId} shareRef={shareRef} canSave={canSave} onCancel={() => setSaving(false)}
            onSaved={async version => { setSaving(false); setSelectedId(version.id); await loadVersions() }} />
        </div>
        : <Button icon="milestone" onClick={() => setSaving(true)}>{msg('Save current version')}</Button>)}

      {!versions ? <LoadingStatus>{msg('Loading…')}</LoadingStatus> : !versions.length
        ? <p className="fl-muted fl-small">{msg('No versions yet. Folio saves snapshots automatically as the document changes.')}</p>
        : <div className="fl-versions" role="listbox" aria-label={msg('Revisions ({count})', { count: versions.length })}>
          {versions.map(v => (
            <button key={v.id} type="button" role="option" aria-selected={v.id === selectedId}
              className={cx('fl-versions__item', v.id === selectedId && 'is-selected')}
              onClick={() => {
                setSelectedId(v.id)
                if (compareToId === v.id) setCompareToId('')
              }}>
              <Badge tone={v.isNamed ? 'accent' : 'neutral'}>v{v.versionNumber}</Badge>
              <span>
                <strong>{versionName(v)}</strong>
                <small>{v.createdByName} · {formatDateTime(v.createdAt)} · {msg('{count, plural, one {# word} other {# words}}', { count: v.wordCount })}</small>
              </span>
            </button>
          ))}
        </div>}

      {selected && (
        <div className="fl-version-detail">
          <div className="fl-between">
            <Segmented<'changes' | 'preview'> ariaLabel={msg('Show')} value={view} onChange={setView}
              options={[{ value: 'changes', label: msg('Changes') }, { value: 'preview', label: msg('Preview') }]} />
            {canRestore && (
              <Button size="sm" icon="refresh" busy={restoring} disabled={view === 'changes' && !compareToId && unchanged}
                title={unchanged && !compareToId ? msg('This version matches the current document.') : undefined}
                onClick={() => restoreSelected()}>
                {msg('Restore v{versionNumber}', { versionNumber: selected.versionNumber })}
              </Button>
            )}
          </div>

          {view === 'changes' ? <>
            <div className="fl-row fl-row--wrap fl-small">
              <span>{msg('From v{versionNumber} to', { versionNumber: selected.versionNumber })}</span>
              {versions!.length > 1 ? (
                <select aria-label={msg('Compare against version')} className="fl-select fl-select--sm fl-version-detail__to"
                  value={compareToId} onChange={e => setCompareToId(e.target.value)}>
                  <option value="">{msg('Current document')}</option>
                  {versions!.filter(v => v.id !== selected.id).map(v => (
                    <option key={v.id} value={v.id}>v{v.versionNumber} · {versionName(v)}</option>
                  ))}
                </select>
              ) : <strong>{msg('Current document')}</strong>}
              {currentDiff && !unchanged && <>
                <Badge tone="success">+{currentDiff.additions}</Badge>
                <Badge tone="danger">-{currentDiff.deletions}</Badge>
              </>}
            </div>
            {currentDiff === undefined ? <LoadingStatus>{msg('Loading…')}</LoadingStatus>
              : !currentDiff ? <Alert tone="danger">{msg('Could not compare these versions.')}</Alert>
                : unchanged ? <p className="fl-version-detail__same">{compareTarget
                  ? msg('No differences between these revisions.')
                  : msg('This version matches the current document.')}</p>
                  : <div className="fl-diff">
                    {diffHunks(currentDiff.lines).map((line, i) => line.type === 'gap'
                      ? <div key={i} className="fl-diff__gap">{msg('{count, plural, one {# unchanged line} other {# unchanged lines}}', { count: line.count })}</div>
                      : <div key={i} className={`fl-diff__line ${line.type !== 'context' ? `fl-diff__line--${line.type}` : ''}`}>
                        <span className="fl-diff__ln">{line.oldLine ?? ''}</span>
                        <span className="fl-diff__ln">{line.newLine ?? ''}</span>
                        <span className="fl-diff__sigil">{line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}</span>
                        <span>{line.content}</span>
                      </div>)}
                  </div>}
          </> : (
            <div className="fl-card fl-version-detail__preview">
              {previewDoc?.id === selected.id
                ? <VersionPreview markdown={previewDoc.markdown} shareRef={shareRef} />
                : <LoadingStatus>{msg('Loading preview…')}</LoadingStatus>}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

export function SaveVersionForm({ documentId, shareRef, canSave, onSaved, onCancel }: {
  documentId: string
  shareRef?: string
  canSave: boolean
  onSaved: (version: DocumentVersionSummary) => void | Promise<void>
  onCancel?: () => void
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
        <input className="fl-input" placeholder={msg('Design review')} maxLength={120} required autoFocus
          value={label} disabled={busy} onChange={e => setLabel(e.target.value)} />
      </Field>
      <Field label={msg('Notes (optional)')}>
        <input className="fl-input" placeholder={msg('What changed?')} maxLength={500}
          value={description} disabled={busy} onChange={e => setDescription(e.target.value)} />
      </Field>
      {!canSave && <p className="fl-small fl-muted" role="status">{msg('Wait for the document to finish syncing before saving a version.')}</p>}
      <div className="fl-btn-row">
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>{msg('Cancel')}</Button>}
        <Button type="submit" variant="primary" busy={busy} disabled={!label.trim() || !canSave}>{msg('Save version')}</Button>
      </div>
    </form>
  )
}
