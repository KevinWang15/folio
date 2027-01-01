/**
 * Folio's desktop app (desktop/): its window (desktop/shell) shows this server with
 * ` FolioDesktop/<version> (<windows|macos>)` added to its user agent and, on the server's pages, lends them
 * `window.folioDesktop` from its preload. The preload also keeps `<html data-window="windows|macos">` and
 * `data-window-state` (the words `maximized` and `focused`, as they apply). With them the page draws the
 * window's title bar (components/WindowTitleBar.tsx), shows the app's own settings (Settings → Desktop app)
 * and tells the app when Ask AI's connection or the notifications change. In a browser there is none of it.
 */

export type DesktopPlatform = 'windows' | 'macos'

/** The app's settings, as its native part keeps them for this computer. */
export interface DesktopSettings {
  /**
   * The search box's global shortcut: modifiers (`Ctrl`, `Alt` or `Option`, `Shift`, `Super` or `Cmd`) and a
   * key as KeyboardEvent.code names it (`Space`, `KeyK`, `Digit1`, `F5`), joined by `+`.
   */
  shortcut: string
  startAtLogin: boolean
  /** An OS notification for each new Folio notification. */
  notifications: boolean
  /** The Folio server the app uses: its origin and base path. */
  server: string
  version: string
}

export interface DesktopWindowState {
  maximized: boolean
  focused: boolean
}

export interface FolioDesktop {
  version: string
  platform: DesktopPlatform
  window: {
    minimize(): void
    /** Maximizes the window, or restores it when it's maximized. */
    toggleMaximize(): void
    close(): void
    /** Calls back whenever the window's state changes; returns what stops it. */
    onState(callback: (state: DesktopWindowState) => void): () => void
  }
  settings: {
    get(): Promise<DesktopSettings>
    /**
     * Applies a change at once and answers the settings as they are now. A shortcut that can't be used
     * rejects it, with `shortcutTaken` (another app has it) or `shortcutInvalid` in the error's message.
     */
    set(patch: Partial<DesktopSettings>): Promise<DesktopSettings>
    /** While on, the app lets go of its shortcut, so the keys being pressed for a new one reach the page. */
    recording(on: boolean): Promise<void>
    /** Signs this computer out of the server, forgets Ask AI's connection and the recents, and shows Connect. */
    changeServer(): Promise<void>
  }
  /** Opens a path of Folio's (`/docs/…`) in a new window, or brings up a window that shows it already. */
  openWindow(path: string): void
  /** Ask AI's connection was saved or removed: the app reads it again. */
  aiChanged(): void
  /** Notifications were read or deleted: the app's unread dot asks again. */
  notificationsChanged(): void
}

const USER_AGENT = /\bFolioDesktop\/\S+ \((windows|macos)\)/

const agent = typeof navigator === 'undefined' ? null : USER_AGENT.exec(navigator.userAgent)

/** Whether the page shows in the app's window: its notifications come from the app, not a browser's push service. */
export const inDesktopApp = agent !== null

/** The app's bridge, on the server's pages in its window; undefined in a browser. */
export const desktopApp: FolioDesktop | undefined = typeof window === 'undefined'
  ? undefined
  : (window as Window & { folioDesktop?: FolioDesktop }).folioDesktop

/** The app's platform, in its window. */
export const desktopPlatform: DesktopPlatform | null = desktopApp?.platform ?? (agent?.[1] as DesktopPlatform | undefined) ?? null

/** The search shortcut until someone changes it (desktop/README.md). */
export const DEFAULT_DESKTOP_SHORTCUT: Record<DesktopPlatform, string> = {
  windows: 'Alt+Shift+Space',
  macos: 'Option+Shift+Space',
}
