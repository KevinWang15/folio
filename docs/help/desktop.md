---
title: Desktop app
navTitle: Desktop app
section: Getting started
order: 35
summary: Folio for Windows and Mac. This server in windows of its own, a search box with Ask AI from any app, and notifications on your computer. How to connect and sign in, work in several windows, the token the app makes, where its files are and how to uninstall it.
---

The desktop app puts Folio on your computer:

- **Windows of its own.** They show this server, as your browser does, with everything you can do there, and you can open as many as you like, a page in each.
- **A search box from any app.** A shortcut opens it over whatever you are doing. It finds pages, spaces, comments and organizations as you type, and Ask AI answers from your pages in it.
- **Notifications on your computer.** Each new Folio notification shows as one, even while the window is closed, and the app's icon shows a red dot while some are unread.

The app lives in the notification area on Windows and in the menu bar on a Mac. Its menu opens Folio, a new window, the search box, your notifications and its settings, and signs you in or out.

## Download

[Download for Windows](https://github.com/KevinWang15/folio/releases/latest/download/Folio-Setup.exe) [Download for Mac](https://github.com/KevinWang15/folio/releases/latest/download/Folio.dmg)

- **Windows 10 or 11:** run `Folio-Setup.exe`. It installs Folio for your account only, so it needs no administrator.
- **Mac:** open `Folio.dmg` and drag Folio to Applications. The app is signed and notarized by Apple.

Every release, with its checksums (`SHA256SUMS.txt`), is on the [releases page](https://github.com/KevinWang15/folio/releases).

## Connect it to this server

Folio runs on your organization's own server, so the first time the app starts, it asks which one. Once it is installed:

[Connect the app to this server](folio://connect)

The button opens the app's Connect page with this server's address filled in. You can also type the address yourself: it is what your browser shows before `/help`. The app checks that the address answers as a Folio server before it uses it.

To use another server later, choose **Change server…** in Settings → Desktop app.

## Sign in

The window signs in as your browser does, with your password or your organization's single sign-on. Then the app is signed in too: its search box and notifications work while the window is closed. **Sign out**, in the app's menu or in Folio's account menu, signs the whole app out on this computer.

## Search from any app

Press **Alt+Shift+Space** on Windows or **⌥⇧Space** on a Mac, in any app. Type what you are looking for: results come in sections for pages, spaces, comments and organizations.

- **Enter** opens the result in a Folio window, **Shift+Enter** in a new one, and **Ctrl+Enter** (**⌘Enter** on a Mac) in your browser.
- With nothing typed, the box lists the last pages you opened from it and Folio's places: Home, Favorites, Notifications and Ask AI.
- **Tab** asks Ask AI what you typed. It reads the pages you can read, with the model you connected to Ask AI in Folio, and shows the pages and spaces it used as cards that open in the window. Until you [connect a model](/settings/ai), it offers to open Ask AI in the window to do that.

Pick another shortcut in Settings → Desktop app.

## Several windows

Work on several pages side by side, each in a window of its own. All of them are signed in as you.

- **A new window:** **Ctrl+N** (**⌘N** on a Mac), or New Window in the app's menu. It opens Home, a little below and to the right of the window you used last.
- **A page in a new window:** **Ctrl+click** (**⌘-click**) or middle-click a link to a page, or choose **Open in new window** in a page's **…** menu, on a space in the sidebar (right-click it), or with **Shift+Enter** in Folio's search (**Ctrl+K**). If another window already shows that page, it comes to the front instead.
- **Opening a page from the search box, a notification or a `folio://` link** brings up a window that shows it, or uses the window you used last.
- **Closing** a window closes it. The windows you have open when you quit the app come back, with their pages, the next time it starts.

Each window is named after its page, so you can tell them apart in the taskbar, with **Alt+Tab** and in the **Window** menu on a Mac.

## Right-click

Where Folio has no menu of its own, right-clicking gives you the app's: **Copy**, **Paste** and spelling suggestions in text fields, **Search Folio for "…"** on selected text, **Open in new window** and **Copy link** on links to pages, **Open in browser** on other links, the usual items on images, and **Back**, **Forward**, **Reload** and **Copy page link** elsewhere on the page.

## Settings → Desktop app

These settings are for the app on this computer, so [Settings → Desktop app](/settings/desktop) shows only in the app's window. The app's **Settings…** menu item opens it.

| Setting | Does |
| --- | --- |
| Search shortcut | Select it and press the keys you want, such as **Ctrl+Alt+F**. It needs a modifier key, or use a function key. |
| Start at login | Starts the app when you sign in to your computer. It is on from the first start. |
| Show notifications | A notification on this computer for each new Folio notification. Select one to open it in the window. |
| Server | The server the app uses. **Change server…** signs the app out, forgets its Ask AI connection and recent searches, and shows the Connect page. |

In the app, Settings → Notifications says that notifications come from the app; the browser's desktop notifications aren't used in its window.

## The token it makes

While you are signed in, the app keeps a [personal access token](api/index.md#personal-access-tokens) so that its search box, Ask AI and notifications work while the window is closed. It shows in [Settings → Access tokens](/settings/tokens) as **Folio for Windows (*computer name*)** or **Folio for Mac (*computer name*)**.

- It can only read: *Read* for Pages, Spaces, Comments, Versions, Notifications, Favorites, Settings and Access control, and *None* for everything else. Like any token, it never sees more than you can.
- It lasts 90 days, and the app renews it in its last 30 days.
- Signing the app out revokes it. Revoking it in Settings → Access tokens signs the app out on that computer.
- The app keeps it, and your Ask AI connection, encrypted on your computer: for your Windows account on Windows, and in the Keychain on a Mac.

## Where its files are

| | Windows | Mac |
| --- | --- | --- |
| Settings | `%APPDATA%\Folio\config.json` | `~/Library/Application Support/Folio/config.json` |
| Token and Ask AI connection | `%APPDATA%\Folio\credential.json`, encrypted for your Windows account | The Keychain, items named `io.github.kevinwang15.folio` |
| The windows' data, the windows to reopen and recent searches | `%LOCALAPPDATA%\Folio\` | `~/Library/Application Support/Folio/` |
| Logs | `%LOCALAPPDATA%\Folio\` | `~/Library/Logs/Folio/` |

## Uninstall

1. Sign out in the app's menu, so that its token is revoked. You can also revoke it later in [Settings → Access tokens](/settings/tokens).
2. Quit the app from its menu.
3. Remove it. **Windows:** Settings → Apps → Installed apps → Folio → Uninstall. **Mac:** drag Folio from Applications to the Trash, and delete `~/Library/LaunchAgents/io.github.kevinwang15.folio.plist`, which starts it at login.
4. To remove its settings and data too, delete the folders in the table above. On a Mac, also delete the `io.github.kevinwang15.folio` items in Keychain Access.
