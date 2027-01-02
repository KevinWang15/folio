# Folio's desktop app

Folio for Windows and Folio for Mac. The app has two parts:

- **The app windows** (`shell/`, Electron): the person's own Folio server, loaded live in windows of
  its own (no copy of the web UI), so they always show what that server runs. There can be any
  number of them, one page each, all in one session. While a window is hidden, it checks the
  server's `/health` commit every 5 minutes and reloads when a new version is deployed.
- **The native part** (`native/`, Rust + gpui): `folio.exe` in the Windows tray, `Folio.app` in the
  macOS menu bar. It is the only keeper of the token and the Ask AI connection, and it starts and
  drives the window.
  - **Search box**: **Alt+Shift+Space** on Windows, **Option+Shift+Space** on macOS (Settings
    changes it). It searches Folio (`/api/search`) as you type, in sections: Pages, Spaces, Comments,
    Organizations. With nothing typed, it lists Recent (the last five things opened from it, per
    account) and Folio's places (Home, Favorites, Notifications, Ask AI). **Enter** opens the row in
    a window; **Shift+Enter** in a new window; **Ctrl+Enter** (**Cmd+Enter**) in the default browser.
  - **Ask AI in the box**: **Tab** asks what's typed, with the person's own AI connection and
    Folio's read tools over the token. The prompt and tools come from `shared/askSpec.ts`, exported to
    `native/src/ask/spec.json`, so it says what the site's Ask AI says.
  - **Tray / menu bar**: a red dot while there are unread notifications. Its menu: who is signed in;
    Open Folio, New Window, Search, Notifications; Start at login, Settings…; Sign in or out; Quit.
  - **OS notifications**: one for each new Folio notification; clicking it opens it in the window.
    On macOS they need the app's bundle id, so they work only from inside `Folio.app`.
  - **Jump list** (Windows): right-clicking the taskbar button offers Search, New Window and
    Notifications.
  - **`folio:` links**: `folio://open/<path>` opens a page of the server in the window,
    `folio://search` opens the search box, and `folio://connect?server=<url>` opens Connect filled in
    (Help → Desktop app offers this link for its own server).
  - **Settings**: the menu's **Settings…** opens **Settings → Desktop app** (`/settings/desktop`) in
    the window, a section of the site's Settings shown only there
    (`frontend/pages/settings/DesktopSection.tsx`): the search shortcut, start at login, OS
    notifications, the server's address with **Change server…**, and the app's version.

## The server

Folio is self-hosted, so the app has no server of its own. `config.json`'s `server` is the Folio
origin and base path (`https://folio.example.com`, `https://example.com/folio`), empty until one is
chosen.

- **Connect** (`shell/src/connect.html`) is the window's own page, shown until there is a server.
  What the person types may be an address without its scheme (https is assumed) or the address of
  any page of the server: the window tries it and each shorter path, and takes the first whose
  `GET /health` says `{status: 'ok'}` and whose `GET /api/session` answers as Folio does
  (`shell/src/connect.mjs`). It then asks the native part to keep it (`server.set`), which checks it
  again and writes `config.json`, and loads the server.
- `folio://connect?server=<url>` fills Connect in (or, for the server the window is on, just opens it).
- **Change server…** signs out (revoking the token with the window's session), and the native part
  forgets the token, the AI connection, the server and the recents (`server.clear`). Then Connect
  shows, with a way back to the old server. The offline page offers it too.

## Signing in, the token and the AI connection

People sign in the usual way in the window: with a password on `/login`, or with the server's OIDC
identity provider. The native part can't use the window's session cookie, so it gets a personal
access token and the person's AI connection from the window. Nothing on the server is specific to
the desktop app.

- **The token** is named after the computer, `Folio for Windows (<computer>)` or `Folio for Mac
  (<computer>)`, and appears in **Settings → Access tokens**. It only reads: `docs`, `spaces`,
  `comments`, `versions`, `notifications`, `favorites`, `settings` (the person's language) and
  `access` (the search box's Organizations section). It lasts 90 days; the window replaces it in its
  last 30 while you are signed in there, and when a later version asks for other permissions.
- The window makes it with its session (`POST /api/tokens`) after each sign-in and hands it to the
  native part (`credential.set`), which checks it with `GET /api/session` and keeps it as a secret.
  Nothing reads the secret back: `credential.status` answers its state.
- **The AI connection** is the one Folio keeps for the person's Ask AI (`GET /api/ai/keys`; a
  workspace gateway key takes the gateway's address and default model from `GET /api/ai/config`).
  The window reads it with its session at start and after each sign-in, and again whenever the site
  says it changed (`folioDesktop.aiChanged()`), and hands it over with `ai.set` (or `ai.clear` when
  there is none).
- **Signing out**, from the menu or on the site in the window, revokes the token with the window's
  session, then ends the session; the native part forgets the token and the AI connection.
- No token is made, and the AI connection isn't read, while an administrator impersonates someone.
- The window does every token and AI operation one at a time. A token it can't revoke (its session
  is gone) waits in `revoke.json`, and is revoked at the next sign-in on that server.

## Files

| What | Windows | macOS |
| --- | --- | --- |
| The programs | `%LOCALAPPDATA%\Programs\folio\` (`folio.exe`, `Folio Window.exe`) | `/Applications/Folio.app` |
| `config.json`: `server`, the shortcut, notifications, the language | `%APPDATA%\Folio\` | `~/Library/Application Support/Folio/` |
| The token and the AI connection | `%APPDATA%\Folio\credential.json` (DPAPI) | Keychain: service `io.github.kevinwang15.folio`, accounts `token` and `ai` |
| The search box's recents | `%LOCALAPPDATA%\Folio\recents.json` | `~/Library/Application Support/Folio/recents.json` |
| The windows' profile: cookies, cache, `window.json` (the windows to reopen: pages, bounds, maximized; the pages' theme), `revoke.json` | `%LOCALAPPDATA%\Folio\shell\` | `~/Library/Application Support/Folio/shell/` |
| Logs: `folio.log`, `crash.log`, `shell.log` | `%LOCALAPPDATA%\Folio\logs\` | `~/Library/Logs/Folio/` |
| The instance's pipe or socket | `\\.\pipe\folio-<user>` | `~/Library/Application Support/Folio/folio.sock` (0600) |
| Start at login | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `Folio` | `~/Library/LaunchAgents/io.github.kevinwang15.folio.plist` |
| `folio:` links | `HKCU\Software\Classes\folio` | `Folio.app`'s `CFBundleURLTypes` |
| Notifications' name and icon | `HKCU\Software\Classes\AppUserModelId\io.github.kevinwang15.folio` | the bundle |

Uninstalling on Windows removes the programs, the Start menu entry and the registry entries, and
keeps the two `Folio` folders. On macOS, quit Folio from its menu and move `Folio.app` to the Bin;
the folders above stay until you remove them.

## The window

- **Windows**: the window has no frame of the system's. It is clear, and the site draws it when it
  sees `<html data-window="windows">`: 12 px corners with a hairline edge (square when maximized)
  and a title bar with Folio's mark and the page's title at its left, cut with an ellipsis, and the
  minimize, maximize and close buttons (`frontend/components/WindowTitleBar.tsx`).
- **macOS**: the window keeps the traffic lights (`titleBarStyle: 'hiddenInset'`), centred in the
  40 px title strip the site draws for `<html data-window="macos">`, with the mark and the page's
  title centred between them and the same room on the right; the strip moves the window. The
  app has the standard menus (Folio, File, Edit, View, History, Window, Help), so copy, paste and the
  other keys work. **Cmd+N** opens a new window, **Cmd+W** closes one and **Cmd+Q** quits the whole
  app; the Window menu lists the windows.
- **Activation on macOS**: `Folio.app` is a menu bar app (`LSUIElement`), and so is the window
  process while no window is open. While one is, it has a Dock icon and is in Cmd+Tab, as windows
  people work in should be; closing the last takes them away again.
- Each window is titled after its page (the taskbar, Alt+Tab, the Window menu: in the app the site
  sets `document.title` to the page's title alone, without " — Folio"), keeps its own size
  and place, and tells its page its own state: `<html data-window-state>` holds `maximized` and
  `focused`, as they apply.

## Several windows

`shell/src/windows.mjs` keeps the windows; `shell/src/layout.mjs` decides, and its tests say how.

- **Where a page opens** (the search box's Enter, a notification, `folio://open/…`, the tray): in a
  window that shows that page already (the same path, whatever its query and hash), brought up;
  otherwise in the window used last; otherwise in a new one.
- **A new window**, always: File → New Window and **Ctrl+N** / **Cmd+N**, the tray's and the jump
  list's New Window, `folio new-window [path]`, **Shift+Enter** in the search box, **Ctrl/Cmd+click**
  or a middle-click on a link to a Folio page, and Open in New Window in its context menu. It opens
  Home unless given a page, 24 px right of and below the window used last, on the same screen, back
  at its top left when it would leave it.
- **Folio's own "Open in new window"** (the document menu, a space's right-click, Shift+Enter in
  the Ctrl+K dialog) calls `folioDesktop.openWindow(path)`: a window that shows that page is brought
  up, or a new one opens. From the page's own window, it always opens a second one.
- **Closing** a window closes it; closing the last one hides it, so the next opens at once. Quit
  closes them all, and the windows open then come back at the next start, on their pages, where
  they were (those on another server don't).
- Sign-in, sign-out and Change server apply to every window: after a sign-out the others show the
  sign-in page, after a sign-in the others waiting there go where they were going, and Change server
  keeps one window, for Connect.

## Context menus

Right-clicking a page that shows no menu of its own (Folio's menus call `preventDefault`, and then
Electron shows none) gets a native menu, in the page's language (`<html lang>`: English, Chinese or
Japanese). `shell/src/contextmenu.mjs` builds it; its tests cover each kind.

| On | Items |
| --- | --- |
| An editable field | spelling suggestions and Add to Dictionary (a misspelled word), Undo, Redo, Cut, Copy, Paste, Paste as Plain Text, Select All |
| Selected text | Copy, Search Folio for "…" (the native part's search box, `search.open`), Look Up "…" (macOS) |
| A link to a Folio page | Open, Open in New Window, Copy Link |
| A file of Folio's | Download, Copy Link |
| Another link | Open in Browser, Copy Link |
| A mail link | Copy Address |
| An image | Copy Image, Save Image As…, Copy Image Address |
| Anything else | Back, Forward, Reload, Copy Page Link, Open Page in Browser |

Development builds add Inspect. Spelling uses the system's languages (Chromium's dictionaries on
Windows, the system's spellchecker on macOS).

## How the parts talk

The native part is single-instance. It listens on a named pipe (Windows) or a Unix socket (macOS)
for newline-delimited JSON: requests with ids, their replies, and events it pushes. A second launch
sends it a command and exits: `folio toggle`, `search`, `open <path>`, `new-window [path]`,
`sign-out`, `quit` (the Windows installer uses `quit`). It starts the window process with
`--native-pipe=<address>`, `--user-data=<profile>`, `--server=<url>` when it has one, and what to
show (`--open=<path>` with `--new-window` for a new window, `--connect[=<url>]`, `--sign-in`,
`--sign-out=<tokenId>`); the window process connects back and attaches.

| Method | From | Params → result |
| --- | --- | --- |
| `hello` | anyone | → `{pid, version}` |
| `shell.attach` | the window | `{pid}` → `{version, server}`: this connection is the window's |
| `server.set` | the window | `{server}` → `{server}`: checked, then written to `config.json` |
| `server.clear` | the window | → `{}`: forget the server, the token, the AI connection and the recents |
| `credential.status` | the window | → `{tokenId, username, expiresAt, permissions, valid}` or `null` |
| `credential.set` | the window | `{secret, tokenId, username, expiresAt, permissions}` → `{name}` |
| `credential.clear` | the window | → `{}` |
| `ai.set` | the window | `{providerId, baseUrl, apiKey, model}` → `{}` |
| `ai.clear` | the window | → `{}` |
| `notifications.changed` | the window | → `{}`: the unread count is asked for now |
| `settings.get` | the window | → `{shortcut, startAtLogin, notifications, server, version}` |
| `settings.set` | the window | any of `{shortcut, startAtLogin, notifications}` → the settings; errors `shortcutInvalid`, `shortcutTaken` |
| `settings.recording` | the window | `{on}` → the settings: the native part lets go of its shortcut meanwhile |
| `search.open` | the window | `{query}` → `{}`: the search box, with that text (Search Folio for "…") |
| `command` | a second launch, the window | `{name, path?, newWindow?, server?}` → `{}`: `open` (with `newWindow: true` in a new window), `newWindow`, `show`, `toggle`, `search`, `connect`, `signOut`, `quit`; the window sends `{name: "quit"}` for Cmd+Q |

Events to the window: `{"event":"open","path":"/…"|null,"newWindow":false|true}`, `{"event":"connect","server":"…"|null}`,
`{"event":"signIn"}`, `{"event":"signOut","tokenId":"…"|null}`, `{"event":"credential"}` (the
token stopped working: a signed-in window makes a new one) and `{"event":"quit"}`.

The window's preload (`shell/src/preload.cjs`) lends the server's pages `window.folioDesktop`
(`frontend/desktopApp.ts` has its type): `version`, `platform`, the window's buttons and state,
`settings.get/set/recording/changeServer`, `openWindow(path)`, `aiChanged()` and
`notificationsChanged()`. It reports the page's theme (`data-mdw-theme`) for the window's menus and
background, and its language for the context menu. The site recognizes the window by
` FolioDesktop/<version> (<windows|macos>)` in its user agent.

**The window keeps to the server** (`shell/src/policy.mjs`). What is Folio's on the server's host,
under its base path, is `shared/sitePaths.ts`'s `folioPathKind()`, exported to
`shell/src/site-paths.json` and `native/src/site-paths.json` (`npm run desktop:export`;
`tests/desktop-exports.test.ts` fails when they are stale): Folio's pages stay in the window; its
files (the API, attachments, Help as Markdown) are downloaded with the window's session instead of
replacing the page; anything else the host serves opens in the default browser. While a sign-in is
in progress, from the server's `/oauth/login` until the window is back on its pages, the identity
provider's pages stay too. Every other web or mail link opens in the default browser, and no other
scheme goes anywhere.

## Build

Both versions, `native/Cargo.toml` and `shell/package.json`, must match (`scripts/version.sh`
checks).

**Windows**, on Linux (WSL) with `rustup target add x86_64-pc-windows-gnu`, `mingw-w64`, Node 26
and `wine` with its 32-bit part (electron-builder uses it to set the window exe's icon and to run
the installer's 32-bit stub, which makes the uninstaller). CI builds `folio.exe` on Linux and the
installer on a Windows runner, because GitHub's Linux runners don't run 32-bit programs:

```sh
desktop/scripts/build-windows.sh   # -> desktop/shell/dist/Folio-Setup-<version>.exe
```

It cross-builds `folio.exe` and packages it beside the Electron window with electron-builder: a
per-user NSIS installer (no administrator rights) with `shell/build/installer.nsh`, which makes the
Start menu entry with the app's AppUserModelID and starts the native part. `NATIVE_EXE=<path>`
packages a `folio.exe` built already.

**macOS**, on a Mac with Xcode (and its Metal toolchain, for gpui's shaders), the Rust targets
`aarch64-apple-darwin` and `x86_64-apple-darwin`, and Node 26:

```sh
desktop/scripts/build-macos.sh   # -> desktop/out/Folio.app, desktop/out/Folio-<version>.dmg
```

It builds `folio` for both architectures (`lipo`), the window with electron-builder as a universal
`Folio Window.app`, and nests it: `Folio.app/Contents/MacOS/folio` and
`Folio.app/Contents/Frameworks/Folio Window.app`. Folio.app needs macOS 13: the native part runs
on 11, but Electron 45 needs 13. Signing goes inside out: electron-builder signs
`Folio Window.app` (hardened runtime, `shell/build/entitlements.mac.plist`: V8's JIT only), then
the script signs `Folio.app` around it, then the disk image. With `MACOS_IDENTITY` (a Developer ID
Application identity in a keychain; `MACOS_KEYCHAIN` when it isn't the login keychain) and
`APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID`, it notarizes the app and the disk image with
`notarytool` and staples both. Without `MACOS_IDENTITY` the build is signed ad hoc, for trying it:
remove its quarantine first (`xattr -dr com.apple.quarantine Folio.app`).

**Icons** come from Folio's mark (`frontend/folio.svg`): `node desktop/scripts/render-icons.mjs`
writes the window's (`shell/build/icon.{png,ico,icns}`) and the native part's
(`native/assets/`: `folio.ico`, `folio.icns`, `folio.png`, the tray's `tray.png` and
`tray-unread.png`, and the menu bar's 36 px template images, black with alpha, `tray-template.png`
and `tray-template-unread.png`).

## Tests

```sh
(cd desktop/native && cargo test)                          # the platform-independent parts, on Linux
(cd desktop/native && CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER=wine \
  cargo test --target x86_64-pc-windows-gnu)               # the Windows build, under wine
(cd desktop/shell && npm test)                             # the window: policy, token, AI connection, Connect, IPC, windows, menus
npm run check                                              # Folio's gate; ESLint covers desktop/shell
```

## Release

`.github/workflows/desktop.yml` runs on pushes and pull requests that touch `desktop/` or what the
site exports for it: the tests above and unsigned builds of both installers, as artifacts. A tag
`desktop-v<version>` (the version of both parts; the workflow fails otherwise) builds the release:
the Windows installer and the macOS disk image, signed, notarized and stapled (the job fails when
the signing secrets are missing). It publishes the GitHub release `desktop-v<version>` with
`Folio-Setup-<version>.exe`, `Folio-<version>.dmg`, the same files as `Folio-Setup.exe` and
`Folio.dmg` (what Help links to: `https://github.com/KevinWang15/folio/releases/latest/download/<asset>`),
and `SHA256SUMS.txt`.

```sh
git tag desktop-v0.1.0 && git push origin desktop-v0.1.0
```

The signing secrets are in the repository's `macos-signing` environment, which only `desktop-v*`
tags may use:

| Secret | What |
| --- | --- |
| `MAC_CERTIFICATE_P12` | the Developer ID Application certificate with its private key, a `.p12`, base64 (`base64 -i cert.p12`) |
| `MAC_CERTIFICATE_PASSWORD` | the `.p12`'s password |
| `MAC_NOTARY_APPLE_ID` | the Apple ID of the developer account that notarizes |
| `MAC_NOTARY_APP_PASSWORD` | an app-specific password for that Apple ID (appleid.apple.com) |
| `MAC_TEAM_ID` | the team's ID (10 characters, Membership details) |

The workflow imports the certificate, with Apple's Developer ID intermediate
(`scripts/apple-developer-id-g2.pem`), into a keychain of its own for the job and deletes it after.
The Windows installer isn't code-signed.

## Development

- The window alone: `npm start` in `desktop/shell` (Electron's own binary), optionally with
  `--server=http://127.0.0.1:3000` (or `FOLIO_SERVER`). Without `--native-pipe` it runs without the
  native part: closing the window quits it, and there is no token or AI sync.
- The whole app on Windows: run `folio.exe` with `FOLIO_SHELL` set to an `electron.exe` and
  `FOLIO_SHELL_APP` to the `desktop\shell` folder; on macOS the same with the `Electron.app`'s
  executable. `--profile=DIR` keeps a run's config, secrets and logs under `DIR`.
- The window's Developer Tools: **F12** on Windows, **Option+Cmd+I** on macOS.
- A test run: `FOLIO_SHELL_TEST=<dir>` writes each context menu the window builds to
  `<dir>/menus.jsonl` and lends its pages `window.folioDesktopTest.call(action, params)` (clicks and
  keys as a person gives them, the windows as the app sees them, captures of them, closing a menu
  on one of its items, quitting), so a driver over the DevTools protocol can test it end to end.
- After changing `shared/sitePaths.ts` or `shared/askSpec.ts`: `npm run desktop:export`. After
  changing the mark: `node desktop/scripts/render-icons.mjs`.
