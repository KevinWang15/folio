---
title: Developing plugins with AI agents
navTitle: AI agents
section: Plugins
order: 44
summary: Let a coding agent build, install and check a plugin by itself, with Help as Markdown, a personal access token, and a script that tests the plugin in a headless browser signed in as you.
---

# Developing plugins with AI agents

A coding agent (Claude Code, Codex, Cursor and the like) writes good plugins when it can do three things by itself:

1. **Read the plugin API.** These docs are plain Markdown.
2. **Run the plugin in a real Folio, signed in.** A personal access token signs a headless browser in as you, with only the permissions you give it.
3. **See the result.** A script installs the plugin in that browser, opens the pages you name, saves screenshots and writes a JSON report of the plugin's status, errors and failed requests.

## The loop

1. **You:** in Settings → Access tokens (`/settings/tokens`), create a token that expires in 7 days with the permissions the plugin's pages need (see below). Each permission there says what Read and Write allow. Give it to the agent as `FOLIO_TOKEN`, and the site's address as `FOLIO_SITE`.
2. **You:** add the instructions at the end of this page to the plugin repository's `AGENTS.md` or `CLAUDE.md`, and download the script into it.
3. **The agent:** reads `/llms-full.txt`, then writes or changes the plugin.
4. **The agent:** runs `node folio-plugin.mjs test . --visit <pages> --theme both`. The script packs the plugin, checks it, installs it in a new headless browser signed in with the token, opens the pages and takes screenshots.
5. **The agent:** reads `report.json` and the screenshots, fixes what's wrong and tests again, until `ok` is `true` and the pages look right.
6. **The agent:** runs `node folio-plugin.mjs pack . --out my-plugin.zip` and gives you the ZIP.
7. **You:** install it on the Plugins page, and revoke the token when the work is done.

Nothing the agent does touches your own browser: every test run uses a new one, and the token is only sent to your Folio.

## 1. Give the agent the docs

| Address | What |
| --- | --- |
| `/llms.txt` | An index of every page with a one-line summary, in the [llmstxt.org](https://llmstxt.org) format. |
| `/llms-full.txt` | Every page in one file, for an agent that reads everything at once. |
| `/help/<page>.md` | One page, such as `/help/plugins/hooks.md`. Links point to other pages' Markdown. |

In the app the same pages are at `/help/<page>`, with a Markdown link at the top of each.

## 2. Make a token for the agent

A token's permissions decide what the test browser can do; a missing permission fails only the parts of a page that need it, and the report says which. Every token can already sign the browser in and open the Plugins page.

| To test | Give the token |
| --- | --- |
| Pages and the sidebar | *Pages* and *Spaces*: Read |
| Editing pages, live collaboration, editor actions | *Pages*: Write |
| Comments, version history | *Comments* and *Versions*: Read |
| Home, recent pages, favorites | add *Favorites*: Read |
| The notification bell | *Notifications*: Read |
| Ask AI's saved conversations | *AI*: Read |
| Settings pages | *Settings*: Read |

Ask AI and `ctx.ai` can't run in the test browser, whatever the token's permissions: a token can't read your saved AI keys. Try a plugin's AI features in your own browser.

Give the agent the secret in an environment variable, never in a file it might commit:

```bash
export FOLIO_TOKEN=flpat_...
export FOLIO_SITE=https://folio.example.com
```

> [!WARNING]
> The token acts as you. Anyone who has it can do what its permissions and your access allow until it expires or you revoke it. Keep it out of the repository, chat logs and screenshots, give it as little as works, and revoke it when you're done.

Some things only you, signed in, can do: [What a token can't do](../api/index.md#what-a-token-cant-do) lists them.

## 3. Run the plugin script

`folio-plugin.mjs` is a single Node.js script. Copy it into the plugin repository:

```bash
curl -fsSLO "$FOLIO_SITE/help/files/folio-plugin.mjs"
npm i -D playwright esbuild        # the browser driver, and the bundler for src/ plugins
npx playwright install chromium    # or set CHROME_PATH to a Chrome you have
```

It needs Node.js 20 or later.

The script takes a plugin folder in either [package layout](index.md#package-layout): the files as Folio loads them, or source in `src/` that it bundles with esbuild.

### pack

Builds the package if needed, checks it as Folio will and writes the ZIP:

```bash
node folio-plugin.mjs pack ./my-plugin --out my-plugin.zip
```

```json
{
  "zip": "/work/my-plugin.zip",
  "id": "acme.word-goal",
  "version": "1.0.0",
  "files": 7,
  "bytes": 9214,
  "hooks": ["hooks/doc.js", "hooks/plugin.js"],
  "sha256": "5c0d…"
}
```

It refuses what Folio would refuse: a wrong `pluginApiVersion`, an unknown manifest field, a malformed `id`, a missing stylesheet or icon, an unknown hook in `replaces`, a file in `hooks/` that isn't a hook domain, and a package over the limits. It also catches two mistakes Folio only finds when the plugin starts: a hook file exporting something that isn't a hook, and an import that is neither in the package nor one of the modules Folio provides.

### test

Packs the plugin (or takes a ZIP), opens a new headless Chromium, signs in with `FOLIO_TOKEN`, installs the plugin through `/plugins` as a person would, reloads so boot hooks run, then opens each `--visit` page and saves a screenshot of each. At the end it reads the plugin's card on `/plugins` again for errors and warnings that came up meanwhile.

```bash
node folio-plugin.mjs test ./my-plugin --visit / --visit /help/plugins --theme both --out report
```

| Option | Default | What |
| --- | --- | --- |
| `--site <url>` | `$FOLIO_SITE` | The Folio to test against. |
| `--visit <path>` | `/` | A page to open and screenshot. Repeat for more. |
| `--theme light\|dark\|both` | `light` | The themes to screenshot each page in. |
| `--width`, `--height` | `1440`, `900` | The window size. Try `390` × `844` for a phone. |
| `--full-page` | off | Screenshot the whole page, not just the window. |
| `--settle <ms>` | `1200` | How long to wait on each page after it loads. |
| `--steps <file.mjs>` | | A script of clicks and typing to run afterwards. |
| `--out <dir>` | `folio-plugin-report` | Where the report and screenshots go. |
| `--headed` | off | Show the browser window. |

To open a page by ID, find it first with the API, for example `curl -H "Authorization: Bearer $FOLIO_TOKEN" "$FOLIO_SITE/api/docs?view=recent&limit=1"`, then visit `/docs/<id>`.

The script prints the report, saves it as `report.json`, and exits with **0** when the plugin is running and nothing went wrong, **1** otherwise:

```json
{
  "site": "https://folio.example.com",
  "signedInAs": "mira",
  "plugin": {
    "id": "acme.word-goal",
    "name": "Word Goal",
    "version": "1.0.0",
    "status": "active",
    "error": null,
    "notes": [],
    "hooks": ["doc.sidebarPanels", "plugin.settings"]
  },
  "pages": [
    {
      "path": "/docs/3f2c…",
      "theme": "dark",
      "screenshot": "/work/report/docs-3f2c-dark.png",
      "pageErrors": [],
      "consoleErrors": [],
      "failedRequests": [
        { "method": "GET", "url": "/api/notifications", "status": 403, "code": "missingPermission",
          "why": "the token lacks notifications:read (add it at https://folio.example.com/settings/tokens)" }
      ]
    }
  ],
  "logs": [{ "page": "install", "type": "info", "text": "[Folio plugin acme.word-goal] ready" }],
  "problems": [],
  "ok": true
}
```

| Field | Tells the agent |
| --- | --- |
| `signedInAs` | Whose the token is; `null` without one. |
| `plugin.status`, `plugin.error` | As the plugin's card shows it: `active`, `error` with the message, `conflict` when another plugin already replaces a hook it replaces, `disabled`, or `missing` if installing didn't take. |
| `plugin.notes` | Warnings on the card: a `next()` it skipped without declaring `replaces`, an entry dropped for a missing or duplicate key, why it's on hold. Each is also a problem. |
| `plugin.hooks` | The hooks it registered. A hook missing here was misnamed or exported from the wrong file. |
| `pages[].pageErrors` | Uncaught exceptions on that page. Each is also a problem. |
| `pages[].consoleErrors` | Errors logged to the console. |
| `pages[].failedRequests` | API calls that failed, with `why` naming the token permission that would have allowed them. A failure the plugin doesn't cause is often just a permission the token doesn't have. |
| `logs` | What the plugin logged with `ctx.log`, and Folio's messages about it. |
| `problems` | Why `ok` is false. |

The screenshots are ordinary PNGs: an agent that reads images can look at them and judge the result itself.

### Scripted steps

For more than opening pages, such as opening a panel or typing, pass a module that drives [Playwright](https://playwright.dev/docs/writing-tests). It gets the page, signed in and with the plugin installed, the site's address, `shot(name)` to save a screenshot, and `setTheme('light' | 'dark')`:

```js
// steps.mjs
export default async function ({ page, site, shot }) {
  await page.goto(`${site}/docs/3f2c…`)
  await page.getByRole('button', { name: 'Word goal' }).click()
  await page.getByRole('spinbutton', { name: 'Daily goal' }).fill('800')
  await shot('goal-panel')
}
```

```bash
node folio-plugin.mjs test . --steps steps.mjs
```

A step that throws is reported as a problem. Screenshots go in the `--out` folder.

## Instructions for your agent

Put this in the plugin repository's `AGENTS.md` or `CLAUDE.md`:

```markdown
## Building this Folio plugin

- Read $FOLIO_SITE/llms-full.txt before changing the plugin. Hooks are in /help/plugins/hooks.md and the
  modules you can import in /help/plugins/api.md.
- The plugin is in this folder: manifest.json plus src/ (bundled by the script) or hooks/ and index.js.
- After each change run:
  node folio-plugin.mjs test . --visit <pages to check> --theme both
  Fix everything in report.json's `problems`, check `failedRequests` for missing token permissions, and
  look at every screenshot in both themes. Repeat until `ok` is true and the pages look right.
- Build buttons and form controls from @folio/ui's components (Button, Field, TextInput, Select, TextArea).
  Give the plugin's own markup its own class names and style it with Folio's --fl-… tokens; never use
  Folio's fl-… class names, which change without notice.
- FOLIO_TOKEN and FOLIO_SITE are set in the environment. Never print the token, write it to a file or put
  it in a screenshot.
- When done, run `node folio-plugin.mjs pack . --out <id>.zip` and report the ZIP's path.
```

## Troubleshooting

- *`signing in with FOLIO_TOKEN failed: 401`.* The token is wrong, expired or revoked; make a new one.
- *The plugin did not appear on /plugins.* The ZIP was refused; run `pack` to see why.
- *Pages show errors about missing permissions.* `failedRequests[].why` names them; add them to the token in Settings.
- *Both themes look the same.* The script sets each theme on the page itself, so check that the plugin's styles use Folio's tokens ([Plugin API](api.md)).
