import { useCallback, useEffect, useState } from 'react'
import { notify } from '../lib/notify.ts'
import {
  docVersionsPath,
  type DocumentVersionDetail,
  type DocumentVersionSummary,
  type VersionDiffResponse,
} from '#shared/documents.ts'
import { api } from '../api.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Alert, Badge, Button, Field, MarkdownText, Modal } from '../ui/index.ts'

export function VersionHistoryDrawer({
  open,
  onClose,
  documentId,
  currentMarkdown,
  currentTitle,
  shareToken,
  sharePassword,
  canWrite,
  canRestore,
  onRestored,
}: {
  open: boolean
  onClose: () => void
  documentId: string
  currentMarkdown: string
  currentTitle: string
  shareToken?: string
  sharePassword?: string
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
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [drawerError, setDrawerError] = useState<string | null>(null)

  const shareHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = {}
    if (shareToken) h['X-Share-Token'] = shareToken
    if (sharePassword) h['X-Share-Password'] = sharePassword
    return h
  }, [shareToken, sharePassword])

  const loadVersions = useCallback(async (signal?: AbortSignal) => {
    if (!open) return
    setDrawerError(null)
    try {
      const res = await api<{ versions: DocumentVersionSummary[] }>(docVersionsPath(documentId), {
        headers: shareHeaders(),
        signal,
      })
      if (signal?.aborted) return
      setVersions(res.versions)
      setSelectedId(prev => (prev && res.versions.some(v => v.id === prev) ? prev : res.versions[0]?.id ?? null))
    } catch (err) {
      if (!signal?.aborted) {
        setDrawerError(err instanceof Error ? err.message : 'Could not load version history.')
      }
    }
  }, [open, documentId, shareHeaders])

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
        headers: shareHeaders(),
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setDiff(res) })
        .catch(() => { if (!abort.signal.aborted) setDiff(null) })
    } else {
      void api<DocumentVersionDetail>(`${docVersionsPath(documentId)}/${encodeURIComponent(selectedId)}`, {
        headers: shareHeaders(),
        signal: abort.signal,
      })
        .then(res => { if (!abort.signal.aborted) setPreviewDoc(res) })
        .catch(() => { if (!abort.signal.aborted) setPreviewDoc(null) })
    }
    return () => abort.abort()
  }, [open, documentId, selectedId, compareToId, showChanges, shareHeaders])

  const saveNamed = async () => {
    if (!label.trim()) return
    setSaving(true)
    setDrawerError(null)
    try {
      const created = await api<DocumentVersionSummary>(docVersionsPath(documentId), {
        method: 'POST',
        body: { label: label.trim(), description: description.trim() || undefined, title: currentTitle, markdown: currentMarkdown },
      })
      setLabel('')
      setDescription('')
      setSelectedId(created.id)
      await loadVersions()
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Failed to save version')
    } finally {
      setSaving(false)
    }
  }

  const restoreSelected = async () => {
    if (!selectedId) return
    setRestoring(true)
    setDrawerError(null)
    try {
      await api(`${docVersionsPath(documentId)}/${selectedId}/restore`, { method: 'POST' })
      onClose()
      notify.success('Restored document version')
      onRestored()
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Failed to restore version')
    } finally {
      setRestoring(false)
    }
  }

  const selectedVersion = versions.find(v => v.id === selectedId) ?? null
  const compareTarget = versions.find(v => v.id === compareToId) ?? null

  return (
    <Modal open={open} onClose={onClose} title="Version History & Diff" variant="drawer">
      {drawerError && <Alert tone="danger">{drawerError}</Alert>}

      {canWrite && (
        <div className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: '0.84rem', fontWeight: 620 }}>Save Named Milestone</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="fl-input"
              placeholder="e.g. v1.2 — Architecture Review Freeze"
              value={label}
              onChange={e => setLabel(e.target.value)}
            />
            <Button variant="primary" busy={saving} disabled={!label.trim()} onClick={() => void saveNamed()}>
              Save
            </Button>
          </div>
          <Field label="Optional notes">
            <input
              className="fl-input"
              placeholder="What changed in this milestone?"
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </Field>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '0.84rem' }}>Revisions ({versions.length})</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {showChanges && versions.length > 1 && (
              <select
                aria-label="Compare against version"
                className="fl-select fl-select--sm"
                value={compareToId}
                onChange={e => setCompareToId(e.target.value)}
              >
                <option value="">vs Current draft</option>
                {versions.filter(v => v.id !== selectedId).map(v => (
                  <option key={v.id} value={v.id}>vs v{v.versionNumber}{v.label ? ` (${v.label})` : ''}</option>
                ))}
              </select>
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8rem' }}>
              <input type="checkbox" checked={showChanges} onChange={e => setShowChanges(e.target.checked)} />
              Diff
            </label>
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
                  <strong style={{ fontSize: '0.84rem' }}>{v.label ?? v.changeSummary ?? 'Auto snapshot'}</strong>
                </div>
                <span className="fl-faint" style={{ fontSize: '0.74rem' }}>{formatDateTime(v.createdAt)}</span>
              </div>
              <div className="fl-muted" style={{ fontSize: '0.76rem', marginTop: 4 }}>
                {v.createdByName} · {v.wordCount} words
              </div>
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
                  ? `Diff: v${selectedVersion.versionNumber} → ${compareTarget ? `v${compareTarget.versionNumber}` : 'Current'}`
                  : `Snapshot preview: v${selectedVersion.versionNumber}`}
              </strong>
              {showChanges && diff && (
                <>
                  <Badge tone="success">+{diff.additions}</Badge>
                  <Badge tone="danger">-{diff.deletions}</Badge>
                </>
              )}
            </div>
            {canRestore && (
              <Button size="sm" variant="primary" icon="refresh" busy={restoring} onClick={() => void restoreSelected()}>
                Restore v{selectedVersion.versionNumber}
              </Button>
            )}
          </div>

          {showChanges && diff ? (
            <div className="fl-diff" style={{ maxHeight: 320 }}>
              {diff.lines.length === 0 ? (
                <div className="fl-muted fl-small" style={{ padding: 12 }}>No differences between these revisions.</div>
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
              {previewDoc ? <MarkdownText content={previewDoc.markdown} /> : <span className="fl-muted fl-small">Loading preview…</span>}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
