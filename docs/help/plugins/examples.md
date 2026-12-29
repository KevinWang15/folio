---
title: Example plugin
navTitle: Example
section: Plugins
order: 45
summary: Windows 98, a complete plugin that turns Folio into a desktop, to install from the Plugins page and to read.
---

# Example plugin

Download the ZIP, review its code (plugins run with your permissions), then open **Plugins** from the account menu and choose **Install from file**. Reload when Folio asks: the plugin changes how Folio starts. The source is in Folio's repository under `examples/plugins/windows-98/`, packed by `npm run plugins:build`.

| Example | Download | What it shows |
| --- | --- | --- |
| Windows 98 | [ZIP](/help/files/windows-98-v1.0.0.zip) | A `shell.layout` that replaces Folio's frame, pages in windows with `PageView`, Folio's notices as message boxes, and boot hooks for fonts and cursors. |

To make your own version, copy it, give it a new `id` and `name` in `manifest.json`, and pack it with `folio-plugin.mjs` ([Developing plugins with AI agents](agents.md)).

## Windows 98

Folio becomes a desktop. Double-click an icon to open it in a window, drag a title bar to move the window, drag its corner to resize it, and switch windows from the taskbar. Pages you pin in Folio show up as shortcuts on the desktop. **Start** opens Folio's places, search, **Run** and **Shut Down**: in **Run**, try `mspaint`, `notepad`, `explorer`, `control`, or a Folio address such as `/settings`. Right-click the desktop to arrange the icons or change the desktop's colors and screen saver.

`hooks/shell.js` replaces the frame with [`shell.layout`](hooks.md#shelllayout). Folio keeps the frame mounted from page to page, so the windows stay open as you move around. `components/WindowFrame.js` shows each window's page with `PageView` from `@folio/host`; links inside a window move only that window, and `components/Desktop.js` keeps the app's address on the window in front. Pinned pages come from `usePinnedPages`. `hooks/notices.js` turns Folio's notices into message boxes with [`notices.toast`](hooks.md#noticestoast), and `hooks/boot.js` uses [`boot.stockCss`](hooks.md#bootstockcss) and [`boot.beforeMount`](hooks.md#bootbeforemount) so the desktop's fonts and cursors are in place from the start.

![Folio on the Windows 98 desktop, with a page in a window and the Start menu open](../images/example-windows-98.webp)
