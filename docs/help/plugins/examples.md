---
title: Example plugins
navTitle: Examples
section: Plugins
order: 45
summary: Five complete plugins to install from the Plugins page and to read, each showing a different part of the plugin system.
---

# Example plugins

Each example installs from **Examples** on the Plugins page. Their source is in Folio's repository under `examples/plugins/`, written in JSX and built by `npm run plugins:build`. To make your own version, copy one, give it a new `id` and `name` in `manifest.json`, and pack it with `folio-plugin.mjs` ([Developing plugins with AI agents](agents.md)).

| Example | What it shows |
| --- | --- |
| Writer's Toolkit | A document side panel with live stats, editor actions, a setting that changes Ask AI's prompt, `plugin.settings` and `usePluginStorage`. |
| Folio Shell | A new route and sidebar item, the `workspace` data client, a keyboard shortcut in `activate`, and `request.intercept`. |
| Reading Room | Changing Folio's own `/` route while keeping the original, and reordering search results. |
| Typewriter | Turning Folio's fonts off at start-up, re-theming with design tokens, `editor.configure`, and a `shell.layout` that only sometimes replaces the layout. |
| Inkling | An overlay, `ctx.ai`, reading the open page, and a `notices.toast` hook declared in `replaces`. |

## Writer's Toolkit

Open a page and choose **Writing stats** beside the title: words, reading time, tasks, heading levels that skip, long sentences, and words added today against a daily goal. **More formatting** in the editor toolbar gains **Insert today's date**, **Insert table of contents** and **Insert note callout**. The gear on the Plugins page sets the goal and a house style guide that Ask AI follows.

Look at `src/hooks/doc.jsx` for [`doc.sidebarPanels`](hooks.md#docsidebarpanels), `src/hooks/editor.jsx` for [`editor.toolbarActions`](hooks.md#editortoolbaractions), and `src/settings.js` for keeping settings a hook reads in a variable that `ctx.storage.watch` updates.

![The Writing stats panel beside a page](../images/example-writers-toolkit.webp)

## Folio Shell

Choose **Terminal** in the sidebar, or press **Ctrl \`**. Spaces and pages are folders: try `ls`, `cd company-handbook`, `cat <page> | grep -i folio | head -3`, `search onboarding` and `requests`, which lists the API calls Folio made. **Tab** completes names and **↑** recalls commands.

`src/hooks/router.jsx` adds the page with [`router.routes`](hooks.md#routerroutes), wrapped in `RequireAuth` and `AppFrame`; `src/commands.js` reads the workspace with `workspace` from `@folio/host`; `src/hooks/request.js` times requests with [`request.intercept`](hooks.md#requestintercept).

![Folio Shell listing spaces and piping a page through grep](../images/example-folio-shell.webp)

## Reading Room

Home becomes a quiet start page: search as you type, your shortcuts (pin a result to keep it), what you were reading and your spaces. Folio's own Home stays at `/home/classic`, and your shortcuts come first in Ctrl K results.

`src/hooks/router.jsx` changes the element of Folio's `/` route by mapping over the list, and adds the original at a new path; `src/hooks/search.js` reorders hits with [`search.results`](hooks.md#searchresults).

![Reading Room's start page with search results open](../images/example-reading-room.webp)

## Typewriter

Paper and ink colours with book type, a focus mode button in the topbar that hides everything but the page, and optional key sounds. Reload after installing: the fonts change as Folio starts.

`src/hooks/boot.js` turns Folio's web fonts off with [`boot.stockCss`](hooks.md#bootstockcss); `assets/typewriter.css` re-themes by overriding Folio's tokens; `src/hooks/shell.jsx` has a [`shell.layout`](hooks.md#shelllayout) that calls `next()` unless focus mode is on; `src/hooks/editor.js` turns off auto-closing brackets with [`editor.configure`](hooks.md#editorconfigure).

![Typewriter's paper and ink colours on a page](../images/example-typewriter.webp)

## Inkling

A small ink drop in the corner. It scribbles while you write, suggests a break after 25 minutes, shows Folio's success messages in its bubble, and summarises the open page or suggests a better title with your AI model. Click it for its menu.

`src/hooks/shell.jsx` adds it with [`shell.overlays`](hooks.md#shelloverlays); `src/Companion.jsx` uses `ctx.ai.status()` and `ctx.ai.run()` and reads the page with `useActiveDocument`; `src/hooks/notices.js` handles [`notices.toast`](hooks.md#noticestoast), which it lists in `replaces` because it doesn't always call `next()`.

![Inkling in the corner of a page with a writing tip](../images/example-inkling.webp)
