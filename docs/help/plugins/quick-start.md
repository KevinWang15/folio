---
title: Plugin quick start
navTitle: Quick start
section: Plugins
order: 41
summary: Write a plugin that adds a word count to the topbar of every page, package it, install it and change it, in a few minutes.
---

# Plugin quick start

This plugin shows the open page's word count in the topbar. It needs no build step.

## 1. Make the folder

```
word-count/
  manifest.json
  hooks/shell.js
```

`manifest.json` names the plugin:

```json
{
  "pluginApiVersion": 1,
  "id": "me.word-count",
  "name": "Word count",
  "version": "1.0.0",
  "description": "The open page's word count in the topbar."
}
```

## 2. Add the hook

`hooks/shell.js` exports `topbarActions`, which receives the topbar's entries and returns them with one more:

```js
import React from 'react'
import { useActiveMarkdown } from '@folio/host'

function WordCount() {
  const markdown = useActiveMarkdown()
  if (!markdown) return null
  const words = markdown.split(/\s+/).filter(Boolean).length
  return React.createElement('span', { className: 'word-count' }, `${words} words`)
}

export function topbarActions(input, next) {
  return [...next(input), { id: 'word-count', render: () => React.createElement(WordCount) }]
}
```

`next(input)` runs the rest of the chain, so other plugins' entries and Folio's own stay. `useActiveMarkdown()` re-renders the count as the page changes, and is empty when no page is open. [Plugin API](api.md) lists everything `@folio/host` offers.

## 3. Package and install

Zip the folder's contents, with `manifest.json` at the top of the ZIP. With the plugin script from [Developing plugins with AI agents](agents.md):

```bash
node folio-plugin.mjs pack word-count --out word-count.zip
```

It checks the package the way Folio will and says what's wrong. Then open **Plugins** from the account menu, choose **Install from file** and pick `word-count.zip`. Open any page: the count is in the topbar.

## 4. Change it

Change the code, pack it again and install the new ZIP: a package with the same `id` replaces the old one, and its stored values stay. If the plugin breaks Folio, open `/plugins?safeMode=1` and turn it off.

## Next

- Style it: add `"styles": ["assets/style.css"]` to the manifest and use Folio's tokens, such as `color: var(--fl-text-muted)`. For buttons and form controls, use the components from `@folio/ui`, such as `Button`, `TextInput` and `Select`, rather than Folio's class names ([Styling](api.md#styling)).
- Write JSX: put the source in `src/hooks/shell.jsx`, which `folio-plugin.mjs pack` bundles ([Package layout](index.md#package-layout)).
- Read the [example plugins](examples.md): a desktop with pages in windows, a Bash terminal, and an owl that uses AI and the gateway's MCP tools.
