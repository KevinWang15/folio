---
title: Plugin hooks
navTitle: Hooks
section: Plugins
order: 42
summary: How hook middleware runs, orders, replaces and fails, list and render hooks, and a reference for every hook.
---

# Plugin hooks


Every hook is middleware. A handler gets the input, a `next` function and the plugin's `ctx`:

```js
export function systemPrompt(prompt, next, ctx) {
  return next(prompt) + '\n\nAnswer in British English.'
}
```

`next(input)` runs the rest of the chain and returns its result. You can change the input before passing it on, change the result, or both.

**Order.** Plugins run in their order on the Plugins page; the one at the top runs first, so it sees the final result last. Plugins that list the hook in `replaces` run after the others, next to Folio's own value.

**Replacing.** A handler that returns without calling `next()` replaces Folio's value and every plugin below it. List such a hook in `replaces`. For value and list hooks, the Plugins page warns about a plugin that skips `next()` for a hook it doesn't list; for render and boot hooks, `replaces` only moves the plugin next to Folio's own value. Two running plugins can't both replace the same hook: the lower one is put on hold until one is turned off. A handler that skips `next()` only some of the time, such as a toast hook that shows some notices itself, lists the hook in `replaces` too.

**Failures.** If a handler throws, or something it renders throws, Folio marks the plugin Failed, shows the error on its card and skips all its hooks until it is turned off and on again or updated. The rest of the chain carries on as if the plugin weren't there. An error that comes back from `next()` and that you re-throw, such as a failed request, isn't counted against the plugin.

## List hooks

List hooks build a list such as the routes or the sidebar items. The input is an object with the entries so far in `items`, plus context. Return the new array:

```js
export function sidebarItems(input, next) {
  return [...next(input), { id: 'goals', to: '/goals', label: 'Goals', group: 'main', icon: 'star' }]
}
```

- Folio's own entries are in `items`. Change one by mapping over the list and returning a changed copy, for example a route with another `element`.
- Every entry needs its key (`id`, or `path` for routes). When two entries share a key, Folio's own entry wins, then the entry from the plugin highest on the Plugins page. The dropped entry's plugin gets a warning.
- Entries a plugin adds render inside that plugin's error boundary.
- The `/plugins` and `/help/*` routes can't be changed. A `shell.layout` that doesn't show `page` still hides them; [safe mode](index.md) brings them back.

## Render hooks

Render hooks return React nodes. Call `next(props)` to render the rest of the chain, for example to wrap it, or render something else instead.

## Reference

### `boot.stockCss`

Input `{ app, fonts, markdown }`: which of Folio's stylesheets to load. Return the same shape. Runs once at page load, before Folio's CSS is fetched, so changes need a reload. Turning `app` off leaves only a minimal stylesheet on the Plugins page.

### `boot.beforeMount`

Input `{ stockCss }`, the decision above. Runs once at page load, after the stylesheets and before Folio renders. Return nothing, or a promise to wait for.

### `request.intercept`

Input `{ path, init }` for each request Folio makes to its API. Return a promise of a `Response`. Call `next(request)` to send it.

### `shell.layout`

The app frame: the sidebar and the page area. Props: `children` (the stock frame), `main` (the page area), `page` (the current page with its top bar), `sidebar` and `pathname`. Folio draws its dialogs, plugin overlays and the impersonation banner outside the layout, so a replacement layout can't hide them.

The frame stays mounted while people move between pages, so a layout keeps its state from page to page. To show pages somewhere else, such as in windows or tabs, render `PageView` from `@folio/host` for each one instead of `page`.

### `shell.sidebar`

The sidebar. Props: `{ collapsed }`.

### `shell.sidebarItems`

List hook of `{ id, to, label, group, icon }`. `group` is `main`, `admin` or `footer`; `icon` is a Folio icon name.

### `shell.topbar`

Each page's top bar. Props: `children` (the stock contents), `title` and `actions` (what the page put on each side).

### `shell.topbarActions`

List hook of `{ id, render }`, shown on the right of each page's top bar in Folio's frame (not in a `PageView`). Context: `pathname`.

### `shell.overlays`

List hook of `{ id, render }`, rendered once on every page above the content. Context: `pathname`. Position overlays yourself, for example with `position: fixed`.

### `router.routes`

List hook of `{ path, element, signedIn, frame }`, using react-router path patterns. Set `signedIn: true` for pages only signed-in people may see; everyone else is sent to sign in, then back. Pages sit in Folio's frame unless `frame` is `false`, which gives the page the whole screen, as sign-in has. Give a framed page a top bar with `Topbar` from `@folio/host`.

### `search.dialog`

The Ctrl+K search dialog. Props: `{ open, onClose }`.

### `search.results`

Input `{ query, type, results }` after a search in the search dialog returns. Return a promise of the results, for example with hits reordered. Other searches, such as `workspace.search`, Ask AI's and MCP's, don't run it.

### `editor.configure`

Input `{ documentId, options }`: the options Folio passes to the Markora editor when it opens a page. Return the options.

### `editor.toolbarActions`

List hook of `{ id, label, icon, run(document) }`, listed under Plugins in the editor's More formatting menu. Context: `document`, the open page (see `useActiveDocument`).

### `doc.sidebarPanels`

List hook of `{ id, title, icon, render }`. Each panel gets a button in the document header and opens in the side panel. Context: `document`.

### `ask.systemPrompt`

Input: Ask AI's system prompt. Return the prompt.

### `notices.toast`

Input `{ message, tone }` for each notification Folio shows; `tone` is `info`, `success`, `warning` or `error`. Call `next(notice)` to show Folio's toast.

### `plugin.settings`

Renders this plugin's settings in a dialog on the Plugins page; the Settings button appears when the plugin has this hook. Props: `{ onClose }`. Only the plugin's own handler runs.
