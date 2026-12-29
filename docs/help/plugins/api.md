---
title: Plugin API
navTitle: Plugin API
section: Plugins
order: 43
summary: The modules Folio provides to plugins, every @folio/host export, the plugin context and styling with design tokens.
---

# Plugin API

## Modules Folio provides

Import these by name; Folio supplies them at run time, so don't bundle them.

- `react`, `react-dom`, `react/jsx-runtime`, `react-router`: the copies Folio uses. Use react-router's `Link`, `useLocation` and `useParams` as usual.
- `@folio/ui`: Folio's components, such as `Button`, `IconButton`, `Icon`, `Field`, `Switch`, `Segmented`, `Badge`, `Alert`, `Modal`, `FloatingMenu` and `EmptyState`.
- `@folio/api`: `api(path, options)` for authenticated requests to Folio's API, `ApiError` and `isAbortError`.
- `@folio/host`: the rest, listed below.

### `@folio/host`

- `navigate(path, { replace })`: opens an app path without reloading; `replace` takes the current history entry's place.
- `paths`: `home`, `plugins`, `doc(id)`, `space(id)` and `signIn(returnTo)` for links.
- `workspace`: data as the signed-in user. `spaces()`, `tree(spaceId)`, `document(id)`, `documents(view, limit)` for `recent`, `favorites`, `shared` or `trash` pages, `search(query, { type, spaceId, limit })`, `setFavorite({ id, spaceId }, favorite)`, `createPage({ spaceId, parentId, title, markdown })`, which both refresh Folio's lists, and `savePage(id, { markdown, title, yjsEpoch })`, which replaces a page's Markdown, and its title if given, as a whole. Pass the `yjsEpoch` of the page you read (`document(id)` has it): if the page was replaced since, `savePage` fails with a `conflict` ApiError and changes nothing; people editing the page live reload into the new text.
- `openSearch()`: opens global search, as Ctrl K does.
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
- `usePinnedPages()`: the pages pinned to the sidebar, as `{ id, title }`, kept up to date; `undefined` until they have loaded.
- `useAppRoutes()`: every page Folio routes, after plugins, as `{ path, element, signedIn, frame }`.
- `Topbar`: a page's top bar. Props `title` and `actions`. Put it first in a page; in Folio's frame it also holds the app's actions.
- `PageView`: any Folio page drawn where you put it, for a layout that shows pages in windows, tabs or side by side. Props `location` (`{ pathname, search, hash }`), `onNavigate(location, { replace })`, which receives the links and redirects inside the view instead of the app, and `onTitle(title)`, which receives the page's title instead of the browser tab. Keep both callbacks stable. Going back and forward uses the app's history.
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

## Workers and WebAssembly

Folio is cross-origin isolated, so `SharedArrayBuffer` and `Atomics` are available, for WebAssembly threads or a worker that shares memory with the page. Start workers from a `blob:` URL or from a package file through `ctx.assets.url(path)`. Images and other files from other sites still load, without cookies. Browsers that can't isolate a page leave `self.crossOriginIsolated` false; check it before relying on shared memory.
