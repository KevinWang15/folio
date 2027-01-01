import { msg } from '../../i18n/messages.ts'
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { DEFAULT_DESKTOP_SHORTCUT, desktopApp, type DesktopPlatform, type DesktopSettings, type FolioDesktop } from '../../desktopApp.ts'
import { notify } from '../../lib/notify.ts'
import { cx } from '../../lib/utils.ts'
import { Alert, Button, confirm, LoadingStatus, Switch } from '../../ui/index.ts'
import { PageSection } from '../../workspace/Sections.tsx'

/**
 * The desktop app's own settings (desktop/): this computer's rather than the account's, so the page asks the
 * app for them through its bridge (desktopApp.ts), and each applies at once. Shown only in the app's window
 * (SettingsPage.tsx); the app's Settings menu item opens it at /settings/desktop.
 */
export function DesktopSection() {
  return (
    <PageSection title={msg('Desktop app')} description={msg('The Folio app on this computer. Changes apply at once.')}>
      {desktopApp && <Values app={desktopApp} />}
    </PageSection>
  )
}

type Change = Partial<Pick<DesktopSettings, 'shortcut' | 'startAtLogin' | 'notifications'>>

function Values({ app }: { app: FolioDesktop }) {
  const [values, setValues] = useState<DesktopSettings | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    app.settings.get().then(
      settings => { if (live) setValues(settings) },
      () => { if (live) setValues('failed') },
    )
    return () => { live = false }
  }, [app, attempt])

  if (values === null) return <LoadingStatus>{msg('Loading…')}</LoadingStatus>
  if (values === 'failed') {
    return (
      <Alert tone="danger" action={<Button size="sm" icon="refresh" onClick={() => { setValues(null); setAttempt(n => n + 1) }}>{msg('Retry')}</Button>}>
        {msg('Could not read the desktop app’s settings.')}
      </Alert>
    )
  }

  /** Applies a change; what the app answers is how things are now. */
  const change = async (next: Change) => {
    setSaving(true)
    try {
      setValues(await app.settings.set(next))
    } finally {
      setSaving(false)
    }
  }
  const toggle = (next: Change) => {
    change(next).catch(() => notify.error(msg('Could not change the desktop app’s settings.')))
  }
  const changeServer = async () => {
    const accepted = await confirm({
      title: msg('Change server'),
      message: msg('Folio on this computer signs out of {server} and forgets Ask AI’s connection and its recent searches. Then you can connect it to another server.', { server: values.server }),
      confirmLabel: msg('Change server'),
    })
    if (accepted) await app.settings.changeServer()
  }

  const row = (title: string, description: ReactNode, control: ReactNode) => (
    <div className="fl-setting__row">
      <div><h3>{title}</h3>{description}</div>
      {control}
    </div>
  )
  return (
    <>
      <div className="fl-card fl-setting fl-setting--list">
        <ShortcutSetting app={app} shortcut={values.shortcut} change={change} />
        {row(msg('Start at login'), <p>{app.platform === 'macos'
          ? msg('Folio starts in the menu bar when you log in to your Mac.')
          : msg('Folio starts in the notification area when you sign in to Windows.')}</p>, (
          <Switch checked={values.startAtLogin} disabled={saving} label={msg('Start at login')}
            onChange={startAtLogin => toggle({ startAtLogin })} />
        ))}
        {row(msg('Show notifications'), <p>{msg('A notification on this computer for each new mention, reply or share, even while Folio’s window is closed.')}</p>, (
          <Switch checked={values.notifications} disabled={saving} label={msg('Show notifications')}
            onChange={notifications => toggle({ notifications })} />
        ))}
        {row(msg('Server'), <p><code>{values.server}</code></p>, (
          <Button size="sm" onClick={changeServer}>{msg('Change server…')}</Button>
        ))}
      </div>
      <p className="fl-small fl-faint fl-desktop-version">{msg('Folio app {version}', { version: values.version })}</p>
    </>
  )
}

type Said = { tone: 'ok' | 'problem'; text: string } | null

/**
 * The search shortcut: its keys, which a click starts recording; the next combination pressed becomes it.
 * Meanwhile the app lets go of its shortcut, so every key reaches the page.
 */
function ShortcutSetting({ app, shortcut, change }: { app: FolioDesktop; shortcut: string; change: (next: Change) => Promise<void> }) {
  const { platform } = app
  const [recording, setRecording] = useState(false)
  const [held, setHeld] = useState<string[]>([])
  const [said, setSaid] = useState<Said>(null)
  const fallback = DEFAULT_DESKTOP_SHORTCUT[platform]

  // The app takes its shortcut back however recording ends, the page leaving too.
  useEffect(() => {
    if (!recording) return
    void app.settings.recording(true)
    return () => { void app.settings.recording(false) }
  }, [app, recording])

  const stop = () => {
    setRecording(false)
    setHeld([])
  }
  const choose = async (next: string) => {
    stop()
    const shown = readable(next, platform)
    try {
      await change({ shortcut: next })
      setSaid({ tone: 'ok', text: msg('The search shortcut is now {shortcut}.', { shortcut: shown }) })
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      setSaid({
        tone: 'problem',
        text: /\bshortcutTaken\b/.test(reason)
          ? msg('{shortcut} is used by another app. Try another shortcut.', { shortcut: shown })
          : /\bshortcutInvalid\b/.test(reason)
            ? msg('{shortcut} can’t be a shortcut. Try another one.', { shortcut: shown })
            : msg('Could not change the desktop app’s settings.'),
      })
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()
    const modifiers = modifiersOf(event, platform)
    if (event.key === 'Escape' && modifiers.length === 0) return stop()
    if (MODIFIER_CODES.has(event.code)) return setHeld(modifiers)
    const functionKey = /^F([1-9]|1\d|2[0-4])$/.test(event.code)
    if (!functionKey && !modifiers.some(m => m !== 'Shift')) {
      setHeld([])
      return setSaid({ tone: 'problem', text: msg('Hold a modifier key, such as {modifier}, with the key, or use a function key.', { modifier: platform === 'macos' ? '⌘' : 'Ctrl' }) })
    }
    void choose([...modifiers, event.code].join('+'))
  }

  const shown = readable(shortcut, platform)
  return (
    <div className="fl-setting__row">
      <div>
        <h3>{msg('Search shortcut')}</h3>
        <p>{recording ? msg('Press the new shortcut, or Esc to keep this one.') : msg('Opens Folio’s search box from any app.')}</p>
        {said && <p role="status" className={cx('fl-shortcut-said', said.tone === 'problem' && 'is-problem')}>{said.text}</p>}
      </div>
      <div className="fl-shortcut">
        <button
          type="button"
          className={cx('fl-shortcut__keys', recording && 'is-recording')}
          aria-label={recording ? msg('Recording a new shortcut') : msg('Change the search shortcut, now {shortcut}', { shortcut: shown })}
          aria-pressed={recording}
          onClick={() => {
            setSaid(null)
            setRecording(on => !on)
          }}
          onKeyDown={onKeyDown}
          onKeyUp={event => { if (recording) setHeld(modifiersOf(event, platform)) }}
          onBlur={stop}
        >
          {recording
            ? held.length > 0 ? <Keys keys={held.map(part => readablePart(part, platform))} /> : <span>{msg('Recording…')}</span>
            : <Keys keys={parts(shortcut).map(part => readablePart(part, platform))} />}
        </button>
        {!recording && !sameShortcut(shortcut, fallback) && (
          <Button size="sm" variant="ghost" onClick={() => choose(fallback)}>
            {msg('Reset to {shortcut}', { shortcut: readable(fallback, platform) })}
          </Button>
        )}
      </div>
    </div>
  )
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="fl-shortcut__list" aria-hidden="true">
      {keys.map((key, i) => <kbd key={`${key}-${i}`} className="fl-kbd">{key}</kbd>)}
    </span>
  )
}

const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'])

/** The modifiers held, in the app's order and by its names for the platform (DesktopSettings.shortcut). */
function modifiersOf(event: KeyboardEvent, platform: DesktopPlatform): string[] {
  const mac = platform === 'macos'
  return [
    event.ctrlKey && 'Ctrl',
    event.altKey && (mac ? 'Option' : 'Alt'),
    event.shiftKey && 'Shift',
    event.metaKey && (mac ? 'Cmd' : 'Super'),
  ].filter((m): m is string => typeof m === 'string')
}

const parts = (spec: string) => spec.split('+').filter(Boolean)

/** A modifier's one name, whichever the app's notation uses for it. */
function modifierOf(part: string): 'ctrl' | 'alt' | 'shift' | 'meta' | null {
  switch (part.toLowerCase()) {
    case 'ctrl': case 'control': return 'ctrl'
    case 'alt': case 'option': return 'alt'
    case 'shift': return 'shift'
    case 'super': case 'cmd': case 'command': case 'meta': case 'win': return 'meta'
    default: return null
  }
}

const MODIFIER_NAMES: Record<DesktopPlatform, Record<'ctrl' | 'alt' | 'shift' | 'meta', string>> = {
  windows: { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' },
  macos: { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘' },
}

/** One part of a shortcut as people read it: `K` for `KeyK`, `1` for `Digit1`, `Win` or `⌘` for `Super`. */
function readablePart(part: string, platform: DesktopPlatform): string {
  const modifier = modifierOf(part)
  if (modifier) return MODIFIER_NAMES[platform][modifier]
  return /^(?:Key|Digit)(.)$/.exec(part)?.[1] ?? part
}

/** A shortcut as people read it: `Alt+Shift+Space` on Windows, `⌥⇧Space` on a Mac. */
const readable = (spec: string, platform: DesktopPlatform) =>
  parts(spec).map(part => readablePart(part, platform)).join(platform === 'macos' ? '' : '+')

/** Whether two shortcuts are the same keys, whatever names they use. */
const sameShortcut = (a: string, b: string) => {
  const canonical = (spec: string) => parts(spec).map(part => modifierOf(part) ?? part.toLowerCase()).sort().join('+')
  return canonical(a) === canonical(b)
}
