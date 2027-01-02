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
- `@folio/ui`: Folio's components, such as `Button`, `IconButton`, `Icon`, `Field`, `TextInput`, `Select`, `TextArea`, `Switch`, `Segmented`, `Badge`, `Alert` (with an optional `action`, such as a Retry button), `Modal`, `FloatingMenu` and `EmptyState`. `Switch`'s `label` is its name for screen readers; put the visible text beside it. The form controls are [below](#folioui-form-controls).
- `@folio/api`: `api(path, options)` for authenticated requests to Folio's API, `ApiError` and `isAbortError`.
- `@folio/host`: the rest, listed below.

### `@folio/ui` form controls

- `Field`: a `label` above a control, and an optional `hint` and `error` under it. The `TextInput`, `Select` or `TextArea` inside it, however deep, takes the label and is described by the hint and error; an `error` also marks it invalid. A control's own `id` and `aria-describedby` win over the Field's, so give a second control in the same Field an `id` and an `aria-label` of its own. Other content, such as buttons or a radio group, gets no label from the Field; label it yourself.
- `TextInput`: a text box, with `<input>`'s props. `type` is `text` (the default), `email`, `password`, `search`, `url`, `tel`, `number`, `date`, `datetime-local`, `month`, `week` or `time`. `size` is `md` (the default) or `sm`.
- `Select`: a drop-down list, with `<select>`'s props and `<option>` children. `size` is `md` (the default) or `sm`.
- `TextArea`: a box for several lines of text, with `<textarea>`'s props.

All three pass `ref` through to the element and add your `className` to their own.

```jsx
import { Field, Select, TextInput } from '@folio/ui'

function CardSettings({ card, onChange }) {
  return <>
    <Field label="Title" hint="Shown on the card.">
      <TextInput value={card.title} maxLength={40} onChange={e => onChange({ ...card, title: e.target.value })} />
    </Field>
    <Field label="Color">
      <Select value={card.color} onChange={e => onChange({ ...card, color: e.target.value })}>
        <option value="blue">Blue</option>
        <option value="green">Green</option>
      </Select>
    </Field>
  </>
}
```

### `@folio/host`

- `navigate(path, { replace })`: opens an app path without reloading; `replace` takes the current history entry's place.
- `paths`: `home`, `plugins`, `doc(id)`, `space(id)` and `signIn(returnTo)` for links.
- `workspace`: data as the signed-in user. `spaces()`, `tree(spaceId)`, `document(id)`, `documents(view, limit)` for `recent`, `favorites`, `shared` or `trash` pages (`limit` from 1 to 80, 10 by default), `search(query, { type, spaceId, limit })` (`limit` from 1 to 50, 24 by default), `setFavorite({ id, spaceId }, favorite)`, `createPage({ spaceId, parentId, title, markdown })`, which both refresh Folio's lists, and `savePage(id, { markdown, title, yjsEpoch })`, which replaces a page's Markdown, and its title if given, as a whole. Pass the `yjsEpoch` of the page you read (`document(id)` has it): if the page was replaced since, `savePage` fails with a `conflict` ApiError and changes nothing; people editing the page live reload into the new text. It resolves to `{ yjsEpoch, updatedAt }`; pass that new `yjsEpoch` to the next save.
- `openSearch()`: opens global search, as Ctrl K does.
- `notify`: `notify.success(message)`, and likewise `info`, `warning` and `error`. Goes through `notices.toast`.
- `confirm({ title, message, confirmLabel, cancelLabel, tone })`: Folio's confirmation dialog; `tone` is `default` or `danger`. Resolves to `true` or `false`.
- `useSession()`: `{ session, settings, canGlobal, … }`. The signed-in user is `session.user`, `null` when nobody is signed in; `settings` holds their preferences and `canGlobal(capability)` checks a permission.
- `useAskHost()`: opens and closes the Ask AI panel: `openFloating({ page })`, where `page` is `chat`, `settings` or `history`, `closeFloating()`, `toggleFloating()`, and `floatingOpen`.
- `useTheme()`: `system`, `light` or `dark`.
- `useLocale()`, `getLocale()`: the interface language, `en`, `zh-CN` or `ja`. `useLocale()` re-renders when it changes.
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
- `ctx.storage`: values kept in this browser for this plugin. `get(key)`, `set(key, value)`, `delete(key)`, `clear()`, and `watch(key, listener)`, which calls `listener` with each value this tab stores and returns a function that stops it; changes made in other tabs don't reach it. Values must be structured-cloneable. Uninstalling deletes them.
- `ctx.events`: `on(event, listener)` and `emit(event, payload)`, shared by all plugins.
- `ctx.ai`: the user's own AI model, as in Ask AI. [AI in plugins](#ai-in-plugins) has the details.
- `ctx.log`: `debug`, `info`, `warn` and `error`, which write to the console after `[Folio plugin <id>]`.

Most hooks run while Folio renders and must return at once; only `boot.*`, `request.intercept` and `search.results` may return a promise. Keep values a hook needs in a variable, load them in `activate` and update them with `ctx.storage.watch`. Components can use `usePluginStorage` instead.

## AI in plugins

`ctx.ai` runs the model the user connected in Ask AI, for your plugin: your instructions, your functions as tools, Folio's read tools and the workspace gateway's MCP tools, under limits you set. The browser talks to the model directly; your plugin never sees the key. A run is your plugin's alone: it isn't in the user's Ask AI conversations.

Saved AI keys are only available to a person's own sign-in, so `ctx.ai` can't run in a browser signed in with a personal access token ([What a token can't do](../api/index.md#what-a-token-cant-do)).

```js
const run = ctx.ai.run({
  instructions: 'Answer in two sentences.',
  prompt: question,
  folioTools: ['search_documents', 'read_document'],
  maxSteps: 3,
  signal,
})
for await (const event of run.events) {
  if (event.type === 'text-delta') show(event.text)
}
const { status, text } = await run.result
```

`status()` resolves to `ready`, `signedOut`, `notAllowed` (the user may not use AI) or `noKey` (Ask AI isn't connected). Use it to show or hide AI features. It rejects when Folio can't load the session or its AI settings, or when the saved connection uses a provider this Folio doesn't offer.

`run(options)` returns `{ events, result, cancel }` at once:

| Option | |
| --- | --- |
| `prompt` | Required. What to do, or what the user asked. |
| `instructions` | The model's instructions for this run. Ask AI's own aren't included. |
| `context` | Any JSON value the model may use, sent after the prompt. Send only what it needs. |
| `tools` | Your functions: `{ name: { description, inputSchema, execute(input, { signal }) } }`. Input is checked against the schema before `execute` runs. |
| `folioTools` | Folio's read tools, by name: `search_documents`, `list_documents`, `read_document`, `list_document_comments`, `list_spaces`, `get_space_tree`, `list_document_versions`, `get_document_version`, `diff_document_versions`. They read what the user can read. |
| `gatewayTools` | The workspace gateway's MCP tools, by name, such as a web search. They need Ask AI connected to the workspace gateway, whose key they use; otherwise the run fails and `error` says why. |
| `mcpPath` | Where `gatewayTools` are: `/mcp`, the gateway's endpoint (the default), or a Virtual MCP's `/mcp/<slug>`. |
| `output` | `{ schema }`: answer with JSON matching the schema instead of text, in `result.output`. Not with tools. |
| `maxSteps` | Model turns, 1 by default or 4 with tools; at most 8. |
| `maxToolCalls` | 4 by default; at most 10. |
| `maxOutputTokens` | 1200 by default; at most 4000. |
| `signal` | Cancels the run when it aborts. |

A limit that isn't a whole number in its range fails the run, and `error` gives the range; Folio never quietly lowers it.

`events` yields `{ type: 'text-delta', text }`, `{ type: 'tool-start', id, name, input }` and `{ type: 'tool-end', id, name, output }` or `{ …, error }`. `result` never rejects: its `status` is `done`, `limit` (it stopped at a limit; `text` is what it had), `cancelled`, `unavailable` (`reason` says why) or `failed` (`error` says why, never with the key), with `text`, `toolCalls` and `usage`.

`ctx.ai.mcp({ path, signal })` connects to the workspace gateway's MCP endpoint (`path` as for `mcpPath`) with the user's key, without a model: it resolves to `{ tools, call(name, input, { signal }), close() }`, where `tools` lists `{ name, description, inputSchema }` and `call` resolves to MCP's result (`content`, and `isError` when the tool failed). When it can't connect, it rejects with an error whose `reason` is `signedOut`, `notAllowed`, `noKey`, `noGateway` (this Folio has no workspace gateway with an MCP endpoint), `otherProvider` (Ask AI is connected to another provider, whose key the gateway doesn't know) or `unreachable`, and whose `message` says what to do. A `path` that isn't an MCP endpoint, and a failed request to Folio, reject with an error without a `reason`. Ask AI connected to the gateway's own address as an OpenAI-compatible endpoint counts as connected to the gateway. Close it when you're done; it closes when your plugin stops. Calls through it aren't counted against any run.

Run on the user's action rather than on every page load, keep the limits small, let people stop a run, and treat what tools and pages return as untrusted text: say so in your instructions. Tools that change things deserve the user's own click to confirm.

## Styling

Folio's colors, radii, shadows and fonts are CSS variables such as `--fl-bg`, `--fl-bg-elevated`, `--fl-text`, `--fl-text-muted`, `--fl-border`, `--fl-accent`, `--fl-radius`, `--fl-shadow`, `--fl-font` and `--fl-mono`. They use `light-dark()`, so styles built on them follow the light and dark themes. A theme plugin overrides them on `:root`.

Folio's frame isn't selectable, as in a desktop app, and your plugin's markup inherits that; text boxes stay selectable. Set `user-select: text` (with `-webkit-user-select: text` for Safari) on the text you want people to select and copy, such as an answer or a result.

In Folio's [desktop app](../desktop.md), the window's title bar sits above the page, `--fl-titlebar` tall (`0px` in a browser). A layout that fills the window with `position: fixed` starts at `top: var(--fl-titlebar)`, or the title bar covers its top.

Folio's class names (`fl-…`) change without notice, so don't put them on your markup or in your CSS. For buttons, text boxes, drop-down lists and Folio's other controls, use the `@folio/ui` components; give the rest of your markup your own class names and style it with the tokens. A theme that restyles Folio's own markup, as Windows 98 does, has to follow those changes.

## Workers and WebAssembly

Folio is cross-origin isolated, so `SharedArrayBuffer` and `Atomics` are available, for WebAssembly threads or a worker that shares memory with the page. Start workers from a `blob:` URL or from a package file through `ctx.assets.url(path)`. Images and other files from other sites still load, without cookies. Browsers that can't isolate a page leave `self.crossOriginIsolated` false; check it before relying on shared memory.
