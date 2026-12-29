---
title: Example plugins
navTitle: Examples
section: Plugins
order: 45
summary: Two complete plugins that each replace Folio's frame, Windows 98 and Linux Terminal, to install from the Plugins page and to read.
---

# Example plugins

Download a ZIP, review its code (plugins run with your permissions), then open **Plugins** from the account menu and choose **Install from file**. Reload when Folio asks: both change how Folio starts. The source is in Folio's repository under `examples/plugins/`, packed by `npm run plugins:build`.

| Example | Download | What it shows |
| --- | --- | --- |
| Windows 98 | [ZIP](/help/files/windows-98-v1.0.0.zip) | A `shell.layout` that replaces Folio's frame, pages in windows with `PageView`, Folio's notices as message boxes, and boot hooks for fonts and cursors. |
| Linux Terminal | [ZIP](/help/files/linux-terminal-v1.0.0.zip) | A whole-window `shell.layout` with a Bash interpreter and Vim in WebAssembly, Folio's data as files that save back through `workspace`, the app's address following the shell, and `search.dialog` and `shell.overlays` turned off. |

Both replace `shell.layout`, so turn on one at a time: Folio puts the other on hold ([Plugin hooks](hooks.md) says why). To make your own version, copy one, give it a new `id` and `name` in `manifest.json`, and pack it with `folio-plugin.mjs` ([Developing plugins with AI agents](agents.md)).

## Windows 98

Folio becomes a desktop. Double-click an icon to open it in a window, drag a title bar to move the window, drag its corner to resize it, and switch windows from the taskbar. Pages you pin in Folio show up as shortcuts on the desktop. **Start** opens Folio's places, search, **Run** and **Shut Down**: in **Run**, try `mspaint`, `notepad`, `explorer`, `control`, or a Folio address such as `/settings`. Right-click the desktop to arrange the icons or change the desktop's colors and screen saver.

`hooks/shell.js` replaces the frame with [`shell.layout`](hooks.md#shelllayout). Folio keeps the frame mounted from page to page, so the windows stay open as you move around. `components/WindowFrame.js` shows each window's page with `PageView` from `@folio/host`; links inside a window move only that window, and `components/Desktop.js` keeps the app's address on the window in front. Pinned pages come from `usePinnedPages`. `hooks/notices.js` turns Folio's notices into message boxes with [`notices.toast`](hooks.md#noticestoast), and `hooks/boot.js` uses [`boot.stockCss`](hooks.md#bootstockcss) and [`boot.beforeMount`](hooks.md#bootbeforemount) so the desktop's fonts and cursors are in place from the start.

![Folio on the Windows 98 desktop, with a page in a window and the Start menu open](../images/example-windows-98.webp)

## Linux Terminal

Folio becomes a Bash terminal. Your spaces are folders under `/spaces` and each page a Markdown file; a page with subpages also has a folder of the same name. Try `ls /spaces`, `cd` into a space, `less` a page, `grep -ril roadmap /spaces`, `search onboarding`, `browse` to pick a page with the keyboard, `vim` to edit a page (`:w` saves it to Folio; changing the first line renames it), and `star` to add one to `~/favorites`. Files you create in `~` and `/tmp` last until you reload. To use Folio's own pages, open `/plugins?safeMode=1`.

`components/filesystem.js` presents Folio's data as read-only files that load as you read them, and `components/folio.js` reads them through `workspace` from `@folio/host`. `components/commands.js` adds Folio's commands to the just-bash interpreter; `star`, `login` and `logout` run only when typed at the prompt. `components/vim.js` runs vim.wasm in a worker started from the package's files, which needs the shared memory Folio's cross-origin isolation allows ([Workers and WebAssembly](api.md#workers-and-webassembly)), and saves each `:w` with `workspace.savePage`, refusing when the page changed meanwhile. The app's address follows the folder you are in, and opening an address shows its folder or page. `hooks/search.js` and `hooks/shell.js` turn off Folio's search dialog and other plugins' overlays, which would cover the terminal.

![Linux Terminal listing spaces and searching pages with grep](../images/example-linux-terminal.webp)
