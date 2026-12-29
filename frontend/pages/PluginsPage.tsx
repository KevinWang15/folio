import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { PLUGIN_SAFE_MODE_PARAM } from '#shared/plugins.ts'
import { withBase } from '../lib/base.ts'
import { formatBytes } from '../lib/utils.ts'
import { notify } from '../lib/notify.ts'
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
import { Alert, Badge, Button, confirm, Icon, IconButton, Modal } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

const EXAMPLES_INDEX = '/examples/plugins/index.json'

interface ExamplePlugin {
  id: string
  name: string
  version: string
  description: string
  file: string
  sizeBytes: number
}

const STATUS: Record<PluginStatus, { tone: 'neutral' | 'success' | 'warning' | 'danger'; label: () => string }> = {
  active: { tone: 'success', label: () => msg('Running') },
  disabled: { tone: 'neutral', label: () => msg('Off') },
  safeMode: { tone: 'warning', label: () => msg('Paused') },
  incompatible: { tone: 'warning', label: () => msg('Incompatible') },
  conflict: { tone: 'danger', label: () => msg('On hold') },
  error: { tone: 'danger', label: () => msg('Failed') },
}

function useExamples(): ExamplePlugin[] {
  const [examples, setExamples] = useState<ExamplePlugin[]>([])
  useEffect(() => {
    const abort = new AbortController()
    fetch(withBase(EXAMPLES_INDEX), { signal: abort.signal })
      .then(res => (res.ok ? res.json() as Promise<{ plugins: ExamplePlugin[] }> : { plugins: [] }))
      .then(index => setExamples(index.plugins))
      .catch(() => undefined)
    return () => abort.abort()
  }, [])
  return examples
}

function PluginCard({ entry, index, count, onSettings }: {
  entry: PluginRuntimeEntry
  index: number
  count: number
  onSettings: () => void
}) {
  const snapshot = usePluginHostSnapshot()
  const status = STATUS[entry.status]
  const hasSettings = entry.status === 'active' && hasScopedHook(entry.id, 'plugin.settings')
  const move = (delta: -1 | 1) => {
    const ids = snapshot.entries.map(e => e.id)
    ids.splice(index + delta, 0, ...ids.splice(index, 1))
    void reorderActivePlugins(ids)
  }
  return (
    // The data attributes are read by folio-plugin.mjs (docs/plugin-agents.md, served at /help/plugin-agents); keep them stable.
    <li className="fl-card fl-plugin" data-plugin-id={entry.id} data-plugin-status={entry.status}>
      <div className="fl-plugin__head">
        {entry.iconUrl
          ? <img className="fl-plugin__icon" src={entry.iconUrl} alt="" />
          : <span className="fl-plugin__icon fl-plugin__icon--blank"><Icon name="puzzle" size={20} /></span>}
        <div className="fl-plugin__title">
          <div className="fl-row fl-row--wrap">
            <strong>{entry.manifest.name}</strong>
            <Badge tone={status.tone}>{status.label()}</Badge>
          </div>
          <p className="fl-faint fl-small">
            {[`v${entry.manifest.version}`, entry.manifest.author, formatBytes(entry.sizeBytes)].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="fl-plugin__actions">
          <IconButton size="sm" variant="ghost" icon="arrowUp" label={msg('Move up')} disabled={index === 0} onClick={() => move(-1)} />
          <IconButton size="sm" variant="ghost" icon="chevronDown" label={msg('Move down')} disabled={index === count - 1} onClick={() => move(1)} />
          {hasSettings && <Button size="sm" icon="settings" onClick={onSettings}>{msg('Settings')}</Button>}
          <Button size="sm" variant={entry.enabled ? 'default' : 'primary'} onClick={() => togglePluginEnabled(entry.id, !entry.enabled)}>
            {entry.enabled ? msg('Turn off') : msg('Turn on')}
          </Button>
          <IconButton size="sm" variant="ghost" icon="trash" label={msg('Uninstall {name}', { name: entry.manifest.name })} onClick={async () => {
            const ok = await confirm({
              title: msg('Uninstall plugin'),
              message: msg('Uninstall “{name}” and delete what it stored in this browser?', { name: entry.manifest.name }),
              confirmLabel: msg('Uninstall'),
              tone: 'danger',
            })
            if (!ok) return
            await uninstallPlugin(entry.id)
            notify.success(msg('Uninstalled {name}', { name: entry.manifest.name }))
          }} />
        </div>
      </div>

      {entry.manifest.description && <p className="fl-muted fl-small">{entry.manifest.description}</p>}

      {entry.error && <div data-plugin-error><Alert tone="danger">{entry.error}</Alert></div>}
      {entry.conflicts?.map(conflict => (
        <div key={conflict.hook} data-plugin-warning>
          <Alert tone="danger">
            {msg('On hold: {ownerName} already replaces {hook}. Turn one of them off.', { ownerName: conflict.ownerName, hook: conflict.hook })}
          </Alert>
        </div>
      ))}
      {entry.warnings.length > 0 && (
        <Alert tone="warning">
          <ul className="fl-plugin__warnings">{entry.warnings.map(warning => <li key={warning} data-plugin-warning>{warning}</li>)}</ul>
        </Alert>
      )}

      {entry.registeredHooks.length > 0 && (
        <details className="fl-plugin__hooks">
          <summary>{msg('{count, plural, one {Uses # hook} other {Uses # hooks}}', { count: entry.registeredHooks.length })}</summary>
          <div className="fl-row fl-row--wrap">{entry.registeredHooks.map(hook => <code key={hook} data-plugin-hook>{hook}</code>)}</div>
        </details>
      )}
    </li>
  )
}

export default function PluginsPage() {
  const snapshot = usePluginHostSnapshot()
  const examples = useExamples()
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const { busy: installing, run } = usePendingAction('install-plugin')
  const [settingsFor, setSettingsFor] = useState<PluginRuntimeEntry | null>(null)

  usePageTitle(msg('Plugins'))
  useEffect(() => { void syncPluginList() }, [])

  const install = (load: () => Promise<File | ArrayBuffer | undefined>) => run(async () => {
    try {
      const file = await load()
      if (!file) return
      const result = await installAndActivatePluginZip(file)
      notify.success(result.upgraded
        ? msg('Updated {name}', { name: result.record.manifest.name })
        : msg('Installed {name}', { name: result.record.manifest.name }))
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Plugin installation failed'))
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  })

  const installExample = (example: ExamplePlugin) => install(async () => {
    const res = await fetch(withBase(`/examples/plugins/${example.file}`))
    if (!res.ok) throw new Error(msg('Could not download {name}.', { name: example.name }))
    return res.arrayBuffer()
  })

  const installed = new Map(snapshot.entries.map(entry => [entry.id, entry]))

  return (
    <AppFrame
      topbarLeft={<h1 className="fl-topbar__title">{msg('Plugins')}</h1>}
      topbarRight={
        snapshot.entries.some(e => e.enabled) && (
          <Button size="sm" variant="ghost" onClick={async () => {
            const ok = await confirm({
              title: msg('Turn off all plugins'),
              message: msg('Turn off every plugin installed in this browser?'),
              confirmLabel: msg('Turn off all'),
            })
            if (!ok) return
            await disableAllPlugins()
            notify.success(msg('All plugins are off'))
          }}>
            {msg('Turn off all')}</Button>
        )
      }
    >
      <div className="fl-page" data-plugins-page="true">
        <div className="fl-page__inner fl-page__inner--narrow fl-plugins">
          <p className="fl-muted">
            {msg('Plugins change how Folio looks and works in this browser. They run with your permissions, so install only plugins you trust.')}{' '}
            <Link to="/help/plugins">{msg('Read the plugin guide')}</Link>
          </p>

          {snapshot.safeMode && (
            <Alert tone="warning">
              <div className="fl-between">
                <span>{msg('Safe mode: plugins are paused until you leave it.')}</span>
                <Button size="sm" onClick={() => { window.location.href = withBase('/plugins') }}>{msg('Exit safe mode')}</Button>
              </div>
            </Alert>
          )}

          {snapshot.needsReload && (
            <Alert tone="info">
              <div className="fl-between">
                <span>{msg('Reload to finish: a plugin that changes how Folio starts was added, changed or turned off.')}</span>
                <Button size="sm" variant="primary" onClick={() => window.location.reload()}>{msg('Reload now')}</Button>
              </div>
            </Alert>
          )}

          <section className="fl-plugins__section">
            <div className="fl-between">
              <h2>{msg('Installed')}</h2>
              <Button size="sm" icon="upload" busy={installing} onClick={() => fileRef.current?.click()}>{msg('Install from file')}</Button>
            </div>
            <input ref={fileRef} type="file" accept=".zip,application/zip" hidden
              onChange={e => install(async () => e.target.files?.[0])} />
            {snapshot.entries.length > 0 ? (
              <ul className="fl-plugins__list">
                {snapshot.entries.map((entry, idx) => (
                  <PluginCard key={entry.id} entry={entry} index={idx} count={snapshot.entries.length} onSettings={() => setSettingsFor(entry)} />
                ))}
              </ul>
            ) : (
              <button
                type="button"
                disabled={installing}
                className={`fl-dropzone${dragging ? ' is-dragging' : ''}`}
                onDragOver={e => { e.preventDefault(); setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => {
                  e.preventDefault()
                  setDragging(false)
                  install(async () => e.dataTransfer.files?.[0])
                }}
                onClick={() => fileRef.current?.click()}
              >
                <Icon name="upload" size={22} />
                <strong>{installing ? msg('Installing plugin…') : msg('Drop a plugin ZIP here, or choose a file')}</strong>
                <span className="fl-muted fl-small">{msg('Or try one of the examples below.')}</span>
              </button>
            )}
          </section>

          {examples.length > 0 && (
            <section className="fl-plugins__section">
              <h2>{msg('Examples')}</h2>
              <p className="fl-muted fl-small">{msg('Small plugins that show what each part of the plugin system can do. Their source is in examples/plugins.')}</p>
              <ul className="fl-plugins__examples">
                {examples.map(example => {
                  const current = installed.get(example.id)
                  return (
                    <li key={example.id} className="fl-card fl-plugin-example">
                      <strong>{example.name}</strong>
                      <p className="fl-muted fl-small">{example.description}</p>
                      <div className="fl-between">
                        <span className="fl-faint fl-small">{formatBytes(example.sizeBytes)}</span>
                        {current?.manifest.version === example.version
                          ? <Badge tone="success">{msg('Installed')}</Badge>
                          : <Button size="sm" busy={installing} onClick={() => installExample(example)}>{current ? msg('Update') : msg('Install')}</Button>}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {!snapshot.safeMode && snapshot.entries.length > 0 && (
            <p className="fl-faint fl-small">
              {msg('If a plugin breaks Folio, open this page in safe mode to turn it off:')}{' '}
              <a href={withBase(`/plugins?${PLUGIN_SAFE_MODE_PARAM}=1`)}>{`/plugins?${PLUGIN_SAFE_MODE_PARAM}=1`}</a>
            </p>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(settingsFor)}
        onClose={() => setSettingsFor(null)}
        title={settingsFor ? msg('{name} settings', { name: settingsFor.manifest.name }) : msg('Plugin settings')}
      >
        {settingsFor && renderScopedHook(settingsFor.id, 'plugin.settings', { onClose: () => setSettingsFor(null) })}
      </Modal>
    </AppFrame>
  )
}
