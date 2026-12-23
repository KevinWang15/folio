import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { docVersionsPath, type DocumentVersionSummary, type VersionDiffResponse } from '#shared/documents.ts'
import { api } from '../api.ts'
import { formatDateTime } from '../lib/utils.ts'
import { Badge, Button, Field, Modal } from '../ui/index.ts'

export function VersionHistoryDrawer({
  open,
  onClose,
  documentId,
  currentMarkdown,
  currentTitle,
  canWrite,
  canRestore,
  onRestored,
}: {
  open: boolean
  onClose: () => void
  documentId: string
  currentMarkdown: string
  currentTitle: string
  canWrite: boolean
  canRestore: boolean
  onRestored: () => void
}) {
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [diff, setDiff] = useState<VersionDiffResponse | null>(null)
  const [showChanges, setShowChanges] = useState(true)
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const loadVersions = useCallback(async () => {
    if (!open) return
    const res = await api<{ versions: DocumentVersionSummary[] }>(docVersionsPath(documentId))
    setVersions(res.versions)
    if (res.versions[0] && !selectedId) setSelectedId(res.versions[0].id)
  }, [open, documentId, selectedId])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void loadVersions() })
    return () => { active = false }
  }, [loadVersions])

  useEffect(() => {
    if (!open || !selectedId) return
    void api<VersionDiffResponse>(`${docVersionsPath(documentId)}/diff?from=${encodeURIComponent(selectedId)}`)
      .then(setDiff)
      .catch(() => setDiff(null))
  }, [open, documentId, selectedId])

  const saveNamed = async () => {
    if (!label.trim()) return
    setSaving(true)
    try {
      const created = await api<DocumentVersionSummary>(docVersionsPath(documentId), {
        method: 'POST',
        body: { label: label.trim(), description: description.trim() || undefined, title: currentTitle, markdown: currentMarkdown },
      })
      setLabel('')
      setDescription('')
      setSelectedId(created.id)
      toast.success(`Saved version "${created.label}"`)
      await loadVersions()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save version')
    } finally {
      setSaving(false)
    }
  }

  const restoreSelected = async () => {
    if (!selectedId) return
    setRestoring(true)
    try {
      await api(`${docVersionsPath(documentId)}/${selectedId}/restore`, { method: 'POST' })
      toast.success('Restored document version')
      await loadVersions()
      onRestored()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to restore version')
    } finally {
      setRestoring(false)
    }
  }

  const selectedVersion = versions.find(v => v.id === selectedId) ?? null

  return (
    <Modal open={open} onClose={onClose} title="Version History & Diff" variant="drawer">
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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: '0.84rem' }}>Revisions ({versions.length})</strong>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8rem' }}>
            <input type="checkbox" checked={showChanges} onChange={e => setShowChanges(e.target.checked)} />
            Show Changes vs Current
          </label>
        </div>
        <div style={{ maxHeight: 210, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {versions.map(v => (
            <button
              key={v.id}
              type="button"
              onClick={() => setSelectedId(v.id)}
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

      {selectedVersion && diff && showChanges && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <strong style={{ fontSize: '0.83rem' }}>Diff: v{selectedVersion.versionNumber} → Current</strong>
              <Badge tone="success">+{diff.additions}</Badge>
              <Badge tone="danger">-{diff.deletions}</Badge>
            </div>
            {canRestore && (
              <Button size="sm" variant="primary" icon="refresh" busy={restoring} onClick={() => void restoreSelected()}>
                Restore v{selectedVersion.versionNumber}
              </Button>
            )}
          </div>
          <div className="fl-diff" style={{ maxHeight: 320 }}>
            {diff.lines.length === 0 ? (
              <div className="fl-muted fl-small" style={{ padding: 12 }}>No differences from current draft.</div>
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
        </div>
      )}
    </Modal>
  )
}
