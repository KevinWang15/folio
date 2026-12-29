---
title: Plugins
summary: What plugins are, the trust model and safe mode, the example plugins, the package layout and manifest, and the plugin lifecycle.
section: Plugins
order: 20
---

# Plugins

Plugins change how Folio looks and works in one browser. A plugin is a ZIP of ES modules, stylesheets and assets. You install it on the Plugins page (`/plugins`, also in the account menu), and Folio keeps it in the browser's IndexedDB. Other people and other browsers don't see it.

Plugins run in the page with your session. They can read and change anything you can, so install only plugins you trust. They are not sandboxed.

If a plugin breaks Folio, open `/plugins?safeMode=1`. Safe mode starts Folio without plugins, so you can turn the broken one off or uninstall it. No plugin can replace the Plugins page itself.

## Try the examples

The Plugins page lists five example plugins with an Install button. Their source is in `examples/plugins/`, and `npm run plugins:build` builds them into `public/examples/plugins/`. Dev and production builds run that script too.

| Example | What it shows |
| --- | --- |
| Writer's Toolkit | A document side panel with live stats, editor actions, a setting that changes Ask AI's prompt, `plugin.settings` and `usePluginStorage`. |
| Folio Shell | A new route and sidebar item, the `workspace` data client, a keyboard shortcut in `activate`, and `request.intercept`. |
| Reading Room | Changing Folio's own `/` route while keeping the original, and reordering search results. |
| Typewriter | Turning Folio's fonts off at start-up, re-theming with design tokens, `editor.configure`, and a `shell.layout` that only sometimes replaces the layout. |
| Inkling | An overlay, `ctx.ai`, reading the open page, and a `notices.toast` hook declared in `replaces`. |

To build your own, copy an example, give it a new `id` and `name`, and run `npm run plugins:build`.

## Package layout

```
manifest.json          required
index.js               optional: activate(ctx), runs when the plugin starts
hooks/<domain>.js      hook handlers, one file per hook domain
assets/…               anything else: CSS, images, fonts, JSON
```

A hook file is named after the first part of the hook names it exports: `hooks/shell.js` may export `layout`, `sidebar`, `sidebarItems`, `topbar`, `topbarActions` and `overlays`. A hook file may export only hook functions. Folio refuses a package that exports anything else from a hook file.

Modules import each other with relative paths (`./lib/stats.js`), so the output of a bundler with code splitting works as is. The examples use esbuild with `react`, `react-dom`, `react/jsx-runtime`, `react-router` and `@folio/*` marked external. A package may hold at most 500 files and 25 MB uncompressed.

### manifest.json

```json
{
  "pluginApiVersion": 1,
  "id": "acme.word-goal",
  "name": "Word Goal",
  "version": "1.0.0",
  "description": "Shows a daily word goal beside each page.",
  "author": "Acme",
  "icon": "assets/icon.svg",
  "styles": ["assets/goal.css"],
  "replaces": []
}
```

- `pluginApiVersion`: must be `1`.
- `id`: 1–64 lowercase letters, digits, `.`, `_` or `-`. Installing a package with an installed `id` updates that plugin.
- `name`, `version`: shown on the Plugins page.
- `description`, `author`, `icon`: optional. `icon` is a path in the package.
- `styles`: stylesheets Folio adds while the plugin runs, in the plugin's place in the Plugins page order. `url()` paths inside them are resolved within the package.
- `replaces`: hooks this plugin may answer without calling `next()`. See below.

Folio rejects unknown manifest fields.

### index.js

```js
export async function activate(ctx) {
  const onKey = event => { /* … */ }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
```

`activate` runs after the hook files are loaded. Return a function to undo what it did; Folio calls it when the plugin stops. Hooks, `ctx.events` listeners and `ctx.storage.watch` listeners are removed for you.

The hooks a plugin can use are in [Plugin hooks](plugin-hooks.md), and what it can import and use is in [Plugin API](plugin-api.md). To have a coding agent build and test a plugin for you, see [Developing plugins with AI agents](plugin-agents.md).

## Lifecycle

- **Install** a ZIP from a file or an example. It starts at once, at the bottom of the list.
- **Turn off** stops it and removes its hooks, styles and listeners. **Uninstall** also deletes its stored values.
- **Order** with the arrows on each card; it decides which plugin runs first.
- **Boot hooks** (`boot.*`) only run when the page loads, so adding, changing or turning off such a plugin asks for a reload. So does doing it in another tab.
- **Failed**: the plugin threw. It stays off until you turn it off and on, or install a new version.
- **On hold**: another plugin higher in the list already replaces the same hook.
- **Paused**: safe mode is on.

## Troubleshooting

- *The card says a hook file exports an unknown hook.* Hook files may export only hook functions; move constants and helpers to another module.
- *Something the plugin adds doesn't appear.* Check the card for warnings: a missing key or a duplicate key drops the entry.
- *A plugin's styles lose to another plugin's.* Stylesheets follow the order on the Plugins page; move the plugin down to apply its styles later.
- *Changes to `boot.stockCss` don't show.* Reload the page.
- *Errors appear in the console.* Each plugin's messages start with `[Folio plugin <id>]`.
