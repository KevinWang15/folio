import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { PLUGIN_API_VERSION, PLUGIN_HOOK_NAMES } from '#shared/plugins.ts'
import { hasScopedHook, renderScopedHook, usePluginHostSnapshot } from '../plugins/registry.ts'
import {
  disableAllPlugins,
  installAndActivatePluginZip,
  reorderActivePlugins,
  syncPluginList,
  togglePluginEnabled,
  uninstallPlugin,
} from '../plugins/runtime.ts'
import type { PluginRuntimeEntry, PluginStatus } from '../plugins/types.ts'
import { Alert, Badge, Button, confirm, EmptyState, Icon, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

function statusTone(status: PluginStatus): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  if (status === 'active') return 'success'
  if (status === 'error' || status === 'conflict') return 'danger'
  if (status === 'incompatible' || status === 'safeMode') return 'warning'
  return 'neutral'
}

export function PluginsPage() {
  const snapshot = usePluginHostSnapshot()
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [settingsPlugin, setSettingsPlugin] = useState<PluginRuntimeEntry | null>(null)

  useEffect(() => {
    document.title = 'Plugins — Folio'
    void syncPluginList()
  }, [])

  const handleInstall = async (file: File | undefined) => {
    if (!file) return
    setInstalling(true)
    try {
      const res = await installAndActivatePluginZip(file)
      toast.success(`${res.upgraded ? 'Updated' : 'Installed'} plugin "${res.record.manifest.name}"`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Plugin installation failed')
    } finally {
      setInstalling(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const moveOrder = async (index: number, delta: -1 | 1) => {
    const next = [...snapshot.entries]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved!)
    await reorderActivePlugins(next.map(e => e.id))
    toast.success('Plugin load order updated')
  }

  return (
    <AppFrame
      topbarLeft={<strong>Client Plugins</strong>}
      topbarRight={
        <div style={{ display: 'flex', gap: 6 }}>
          {snapshot.entries.some(e => e.enabled) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Disable all plugins',
                  message: 'Disable every installed browser plugin?',
                  confirmLabel: 'Disable All',
                })
                if (!ok) return
                await disableAllPlugins()
                toast.success('All plugins disabled')
              }}
            >
              Disable All
            </Button>
          )}
          <Button size="sm" variant="primary" icon="upload" busy={installing} onClick={() => fileRef.current?.click()}>
            Install .zip Plugin
          </Button>
        </div>
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 920 }}>
          <div>
            <h1>Client-Side Plugin Runtime (API v{PLUGIN_API_VERSION})</h1>
            <p className="fl-muted fl-small">
              Extend Folio&apos;s shell, Markora editor, search dialog, and Ask AI prompt using browser-local <code>.zip</code> plugin packages stored in IndexedDB. Safe mode is always available at <code>/plugins?safeMode=1</code>.
            </p>
          </div>

          <Alert tone="info">
            Plugins execute locally in your browser with access to your active Folio session and optional <code>ctx.ai</code> helpers. Only install plugin packages from sources you trust.
          </Alert>

          {snapshot.safeMode && (
            <Alert tone="warning">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <span><strong>Safe Mode Active:</strong> All plugins are paused for this session.</span>
                <Button size="sm" onClick={() => { window.location.href = '/plugins' }}>Exit Safe Mode</Button>
              </div>
            </Alert>
          )}

          {snapshot.needsReload && (
            <Alert tone="info">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <span>A plugin with boot hooks changed. Reload to apply boot CSS / pre-mount hooks.</span>
                <Button size="sm" variant="primary" onClick={() => window.location.reload()}>Reload Now</Button>
              </div>
            </Alert>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={e => void handleInstall(e.target.files?.[0])}
          />

          <button
            type="button"
            className="fl-card"
            style={{
              width: '100%',
              borderStyle: 'dashed',
              borderColor: dragging ? 'var(--fl-accent)' : 'var(--fl-border-strong)',
              background: dragging ? 'var(--fl-accent-soft)' : 'var(--fl-bg-subtle)',
              textAlign: 'center',
              padding: '28px 20px',
              cursor: 'pointer',
              font: 'inherit',
              color: 'inherit',
            }}
            onDragOver={e => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => {
              e.preventDefault()
              setDragging(false)
              void handleInstall(e.dataTransfer.files?.[0])
            }}
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="upload" size={24} style={{ color: 'var(--fl-accent)' }} />
            <div style={{ fontWeight: 600, marginTop: 8 }}>Drop a Folio plugin .zip here or click to browse</div>
            <div className="fl-muted fl-small" style={{ marginTop: 4 }}>
              Must include <code>manifest.json</code> with <code>pluginApiVersion: {PLUGIN_API_VERSION}</code>.
            </div>
          </button>

          {snapshot.entries.length === 0 ? (
            <EmptyState
              icon="puzzle"
              title="No plugins installed"
              description="Install a ZIP package to customize themes, add topbar/editor toolbar actions, add custom routes, or augment Ask AI system instructions."
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {snapshot.entries.map((entry, idx) => {
                const hasSettings = entry.status === 'active' && hasScopedHook(entry.id, 'plugin.settings')
                return (
                  <section key={entry.id} className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong>{entry.manifest.name}</strong>
                          <code className="fl-small">{entry.id}@{entry.manifest.version}</code>
                          <Badge tone={statusTone(entry.status)}>{entry.status}</Badge>
                          {entry.hasBootHooks && <Badge tone="accent">boot hooks</Badge>}
                        </div>
                        {entry.manifest.description && (
                          <p className="fl-muted fl-small" style={{ marginTop: 4 }}>{entry.manifest.description}</p>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                        <Button size="sm" variant="ghost" aria-label="Move plugin up" disabled={idx === 0} onClick={() => void moveOrder(idx, -1)}>↑</Button>
                        <Button size="sm" variant="ghost" aria-label="Move plugin down" disabled={idx === snapshot.entries.length - 1} onClick={() => void moveOrder(idx, 1)}>↓</Button>
                        {hasSettings && (
                          <Button size="sm" icon="settings" onClick={() => setSettingsPlugin(entry)}>
                            Settings
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={entry.enabled ? 'default' : 'primary'}
                          onClick={() => void togglePluginEnabled(entry.id, !entry.enabled)}
                        >
                          {entry.enabled ? 'Disable' : 'Enable'}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            const ok = await confirm({
                              title: 'Uninstall plugin',
                              message: `Uninstall "${entry.manifest.name}" and delete its local plugin storage?`,
                              confirmLabel: 'Uninstall',
                              tone: 'danger',
                            })
                            if (!ok) return
                            await uninstallPlugin(entry.id)
                            toast.success(`Uninstalled ${entry.manifest.name}`)
                          }}
                        >
                          Uninstall
                        </Button>
                      </div>
                    </div>

                    {entry.registeredHooks.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {entry.registeredHooks.map(h => <Badge key={h}>{h}</Badge>)}
                      </div>
                    )}

                    {entry.error && <Alert tone="danger">{entry.error}</Alert>}

                    {entry.conflicts && entry.conflicts.length > 0 && (
                      <Alert tone="danger">
                        Replacement conflict:{' '}
                        {entry.conflicts.map(c => `${c.hook} is already replaced by ${c.ownerName}`).join('; ')}
                      </Alert>
                    )}
                  </section>
                )
              })}
            </div>
          )}

          <section className="fl-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2>Supported Hook Points</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {PLUGIN_HOOK_NAMES.map(name => (
                <Badge key={name}>{name}</Badge>
              ))}
            </div>
            <pre style={{ margin: 0, padding: 12, borderRadius: 'var(--fl-radius-sm)', background: 'var(--fl-bg-subtle)', fontSize: '0.78rem', overflowX: 'auto' }}>{`// manifest.json example
{
  "id": "acme.doc-badges",
  "name": "Doc Status Badges",
  "version": "1.0.0",
  "pluginApiVersion": ${PLUGIN_API_VERSION},
  "description": "Adds custom status actions to the Folio topbar"
}
// hooks/shell.js
export function topbarActions(items, next, ctx) {
  return next([...items, { id: ctx.plugin.id, render: () => null }])
}`}</pre>
          </section>
        </div>
      </div>

      <Modal
        open={Boolean(settingsPlugin)}
        onClose={() => setSettingsPlugin(null)}
        title={settingsPlugin ? `${settingsPlugin.manifest.name} Settings` : 'Plugin Settings'}
      >
        {settingsPlugin && renderScopedHook(settingsPlugin.id, 'plugin.settings', {
          onClose: () => setSettingsPlugin(null),
        })}
      </Modal>
    </AppFrame>
  )
}
