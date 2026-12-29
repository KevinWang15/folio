# Plugins

Plugins change how Folio looks and works in one browser. A plugin is a ZIP of ES modules, stylesheets and assets. You install it on the Plugins page (`/plugins`, also in the account menu), and Folio keeps it in the browser's IndexedDB. Other people and other browsers don't see it.

Plugins run in the page with your session. They can read and change anything you can, so install only plugins you trust. They are not sandboxed.

If a plugin breaks Folio, open `/plugins?safeMode=1`. Safe mode starts Folio without plugins, so you can turn the broken one off or uninstall it. No plugin can replace the Plugins page itself.

## Try the examples

The Plugins page lists five example plugins with an Install button. Their source is in `examples/plugins/`, and `npm run plugins:examples` builds them into `public/examples/plugins/`. Dev and production builds run that script too.

| Example | What it shows |
| --- | --- |
| Writer's Toolkit | A document side panel with live stats, editor actions, a setting that changes Ask AI's prompt, `plugin.settings` and `usePluginStorage`. |
| Folio Shell | A new route and sidebar item, the `workspace` data client, a keyboard shortcut in `activate`, and `request.intercept`. |
| Reading Room | Changing Folio's own `/` route while keeping the original, and reordering search results. |
| Typewriter | Turning Folio's fonts off at start-up, re-theming with design tokens, `editor.configure`, and a `shell.layout` that only sometimes replaces the layout. |
| Inkling | An overlay, `ctx.ai`, reading the open page, and a `notices.toast` hook declared in `replaces`. |

To build your own, copy an example, give it a new `id` and `name`, and run `npm run plugins:examples`.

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

## How hooks work

Every hook is middleware. A handler gets the input, a `next` function and the plugin's `ctx`:

```js
export function systemPrompt(prompt, next, ctx) {
  return next(prompt) + '\n\nAnswer in British English.'
}
```

`next(input)` runs the rest of the chain and returns its result. You can change the input before passing it on, change the result, or both.

**Order.** Plugins run in their order on the Plugins page; the one at the top runs first, so it sees the final result last. Plugins that list the hook in `replaces` run after the others, next to Folio's own value.

**Replacing.** A handler that returns without calling `next()` replaces Folio's value and every plugin below it. Only do that for hooks listed in `replaces`; otherwise the Plugins page shows a warning. Two running plugins can't both replace the same hook: the lower one is put on hold until one is turned off. A handler that calls `next()` only some of the time, like Typewriter's focus mode, doesn't need `replaces`.

**Failures.** If a handler throws, or something it renders throws, Folio marks the plugin Failed, shows the error on its card and skips all its hooks until it is turned off and on again or updated. The rest of the chain carries on as if the plugin weren't there. An error that comes back from `next()` and that you re-throw, such as a failed request, isn't counted against the plugin.

### List hooks

List hooks build a list such as the routes or the sidebar items. The input is an object with the entries so far in `items`, plus context. Return the new array:

```js
export function sidebarItems(input, next) {
  return [...next(input), { id: 'goals', to: '/goals', label: 'Goals', group: 'main', icon: 'star' }]
}
```

- Folio's own entries are in `items`. Change one by mapping over the list and returning a changed copy; Reading Room swaps the element of the `/` route this way.
- Every entry needs its key (`id`, or `path` for routes). When two entries share a key, Folio's own entry wins, then the entry from the plugin highest on the Plugins page. The dropped entry's plugin gets a warning.
- Entries a plugin adds render inside that plugin's error boundary.
- The `/plugins` route can't be changed.

### Render hooks

Render hooks return React nodes. Call `next(props)` to render the rest of the chain, for example to wrap it, or render something else instead.

## Hook reference

### `boot.stockCss`

Input `{ app, fonts, markdown }`: which of Folio's stylesheets to load. Return the same shape. Runs once at page load, before Folio's CSS is fetched, so changes need a reload. Turning `app` off leaves only a minimal stylesheet on the Plugins page.

### `boot.beforeMount`

Input `{ stockCss }`, the decision above. Runs once at page load, after the stylesheets and before Folio renders. Return nothing, or a promise to wait for.

### `request.intercept`

Input `{ path, init }` for each request Folio makes to its API. Return a promise of a `Response`. Call `next(request)` to send it.

### `shell.layout`

The whole app frame. Props: `children` (the stock frame), `main` (topbar and page), `page`, `sidebar`, `topbar`, `dialogs` and `pathname`. A replacement layout must render `dialogs`, which holds search, dialogs, plugin overlays and import progress.

### `shell.sidebar`

The sidebar. Props: `{ collapsed }`.

### `shell.sidebarItems`

List hook of `{ id, to, label, group, icon }`. `group` is `main`, `admin` or `footer`; `icon` is a Folio icon name.

### `shell.topbar`

The topbar. Props: `children` (the stock contents), `title` and `actions` (what the page put on each side).

### `shell.topbarActions`

List hook of `{ id, render }`, shown on the right of the topbar. Context: `pathname`.

### `shell.overlays`

List hook of `{ id, render }`, rendered once on every page above the content. Context: `pathname`. Position overlays yourself, for example with `position: fixed`.

### `router.routes`

List hook of `{ path, element }`, using react-router path patterns. Wrap pages that need a signed-in user in `RequireAuth` and pages that should look like Folio in `AppFrame`, both from `@folio/host`.

### `search.dialog`

The Ctrl+K search dialog. Props: `{ open, onClose }`.

### `search.results`

Input `{ query, type, results }` after a search returns. Return a promise of the results, for example with hits reordered.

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

## Modules Folio provides

Import these by name; Folio supplies them at run time, so don't bundle them.

- `react`, `react-dom`, `react/jsx-runtime`, `react-router`: the copies Folio uses. Use react-router's `Link`, `useLocation` and `useParams` as usual.
- `@folio/ui`: Folio's components, such as `Button`, `IconButton`, `Icon`, `Field`, `Switch`, `Segmented`, `Badge`, `Alert`, `Modal`, `FloatingMenu` and `EmptyState`.
- `@folio/api`: `api(path, options)` for authenticated requests to Folio's API, `ApiError` and `isAbortError`.
- `@folio/host`: the rest, listed below.

### `@folio/host`

- `navigate(path)`: opens an app path without reloading.
- `paths`: `home`, `plugins`, `doc(id)` and `space(id)` for links.
- `workspace`: data as the signed-in user. `spaces()`, `tree(spaceId)`, `document(id)`, `recent(limit)`, `search(query, { type, spaceId, limit })` and `createPage({ spaceId, parentId, title, markdown })`, which also refreshes the sidebar.
- `notify`: `notify.success(message)`, and likewise `info`, `warning` and `error`. Goes through `notices.toast`.
- `confirm({ title, message, confirmLabel, tone })`: Folio's confirmation dialog; resolves to `true` or `false`.
- `useSession()`: the signed-in user, their settings and permissions.
- `useAskHost()`: opens and closes the Ask AI panel, for example `openFloating({ page: 'settings' })`.
- `useTheme()`: `system`, `light` or `dark`.
- `useLocale()`, `getLocale()`: the interface language, such as `en-US`.
- `formatRelativeTime(isoDate)`: "5 min. ago" in the interface language.
- `useActiveDocument()`: the open page, or `null`. It has `documentId`, `title`, `spaceId`, `spaceName`, `canWrite`, `canSuggest`, `getMarkdown()`, `insertMarkdown(markdown)` (at the cursor, as a suggestion while suggesting; returns `false` when the page can't be edited), `selectedText()`, `applyPatch(patch, asSuggestion)`, `setMarkdown(markdown)` and `setTitle(title)`.
- `useActiveMarkdown()`: the open page's Markdown, re-rendering as it is edited.
- `getActiveDocument()`: the open page, for code outside components.
- `usePluginStorage(ctx, key, fallback)`: a stored value as React state. Returns `[value, setValue, loaded]`; every component using the key updates together.
- `useListHook(name, input)`: runs a list hook, for a replacement layout that shows other plugins' entries.
- `usePageTitle(title)`: sets the browser tab title.
- `AppFrame`: Folio's frame for a plugin page. Props `topbarLeft`, `topbarRight` and `children`.
- `RequireAuth`: renders its children for signed-in users and sends everyone else to sign in.
- `MarkdownText`: renders Markdown the way Folio's comments and shared pages do. Prop `content`.

## The plugin context

Every hook and `activate` receive the same `ctx`:

- `ctx.plugin`: `{ id, version }`.
- `ctx.assets`: `has(path)`, `url(path)` for a URL to a package file, and `json(path)`.
- `ctx.storage`: values kept in this browser for this plugin. `get(key)`, `set(key, value)`, `delete(key)`, `clear()`, and `watch(key, listener)`, which calls `listener` with each new value and returns a function that stops it. Values must be structured-cloneable. Uninstalling deletes them.
- `ctx.events`: `on(event, listener)` and `emit(event, payload)`, shared by all plugins.
- `ctx.ai`: the user's own AI model, as in Ask AI. `status()` resolves to `ready`, `signedOut`, `noKey` or `notAllowed`. `run({ prompt, instructions, context, tools, folioTools, output, maxOutputTokens, signal })` resolves to `{ events, result, cancel }`: iterate `events` for `text-delta` events and await `result` for the final text.
- `ctx.log`: `debug`, `info`, `warn` and `error`, prefixed with the plugin's id.

Most hooks run while Folio renders and must return at once; only `boot.*`, `request.intercept` and `search.results` may return a promise. Keep values a hook needs in a variable, load them in `activate` and update them with `ctx.storage.watch`; Writer's Toolkit does this with its settings.

## Styling

Folio's colours, radii, shadows and fonts are CSS variables such as `--fl-bg`, `--fl-bg-elevated`, `--fl-text`, `--fl-text-muted`, `--fl-border`, `--fl-accent`, `--fl-radius`, `--fl-shadow`, `--fl-font` and `--fl-mono`. They use `light-dark()`, so styles built on them follow the light and dark themes. A theme plugin overrides them on `:root`.

Give your own markup your own class names. Folio's class names (`fl-…`) change without notice; style through tokens and `@folio/ui` components instead.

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
