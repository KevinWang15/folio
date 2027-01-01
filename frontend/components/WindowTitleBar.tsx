import '../styles/window.scss'
import { useEffect, useState } from 'react'
import { desktopApp, type DesktopWindowState, type FolioDesktop } from '../desktopApp.ts'
import { msg, useLanguage } from '../i18n/messages.ts'
import { cx } from '../lib/utils.ts'
import { FolioMark, Icon, type IconName } from '../ui/index.ts'

/**
 * The desktop app window's title bar (desktop/shell), --fl-titlebar tall across the top of the page. It is
 * drawn beside the app (main.tsx), so no plugin's `shell.layout` replaces it and a crash keeps it. It moves
 * the window, and a double-click maximizes it. On Windows the window has no frame: the bar shows Folio's
 * mark and name and the minimize, maximize (or restore) and close buttons. On macOS it leaves room for the
 * traffic lights and names the window. Not in a browser.
 */
export function WindowTitleBar() {
  return desktopApp ? <TitleBar app={desktopApp} /> : null
}

/** The state the preload last put on <html data-window-state>, until the window reports a change. */
function currentState(): DesktopWindowState {
  const words = document.documentElement.dataset.windowState
  return { maximized: words?.includes('maximized') ?? false, focused: words?.includes('focused') ?? true }
}

function TitleBar({ app }: { app: FolioDesktop }) {
  useLanguage()
  const [state, setState] = useState(currentState)
  useEffect(() => app.window.onState(setState), [app])
  const windows = app.platform === 'windows'
  return (
    <div className={cx('fl-titlebar', !state.focused && 'is-inactive')}>
      {windows && <FolioMark size={16} />}
      <span className="fl-titlebar__name">Folio</span>
      {windows && (
        <div className="fl-titlebar__buttons">
          <WindowButton icon="windowMinimize" label={msg('Minimize')} onClick={() => app.window.minimize()} />
          <WindowButton
            icon={state.maximized ? 'windowRestore' : 'windowMaximize'}
            label={state.maximized ? msg('Restore down') : msg('Maximize')}
            onClick={() => app.window.toggleMaximize()}
          />
          <WindowButton icon="close" label={msg('Close')} onClick={() => app.window.close()} closes />
        </div>
      )}
    </div>
  )
}

function WindowButton({ icon, label, onClick, closes = false }: { icon: IconName; label: string; onClick: () => void; closes?: boolean }) {
  return (
    <button type="button" className={cx('fl-titlebar__button', closes && 'fl-titlebar__button--close')} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} size={16} strokeWidth={1.3} />
    </button>
  )
}
