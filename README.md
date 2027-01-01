# Folio

**Folio** is an enterprise-ready collaborative Markdown workspace and Wiki knowledge base designed for engineering, product, and operations teams.

Folio Help, for people using and extending Folio, is in [docs/help/](docs/help/index.md) and in the app at `/help`; every page is also Markdown at `/help/<page>.md`, indexed by `/llms.txt`. Read [Authorization and sharing](docs/rbac.md) for the RBAC model, document hierarchy, guest access and attachment rules.

## Key Capabilities

- **Visual Markdown Authoring (`markora`):** WYSIWYG block editor with live Markdown round-trip, compact formatting & table toolbar, in-document find (`Ctrl/Cmd+F`), slash commands (`/`), code blocks, GitHub-style callouts, task checklists, `@mentions`, image/file uploads with status/retry, and auto-generated floating outline.
- **Real-Time Collaborative Editing:** Authenticated, RBAC-enforced Yjs WebSocket hub (`/ws/docs/:docId`) with remote cursors, debounced PostgreSQL persistence, server-side write/Origin/frame-rate enforcement, and epoch-based room eviction on version restore or external REST/MCP writes.
- **Track Changes (Suggesting Mode):** Switch seamlessly between **Editing**, **Suggesting**, and **Viewing** modes to propose inline insertions and deletions, then accept or reject suggestions individually or in bulk.
- **Comments and highlights** — Discuss a passage by highlighting it, or start a thread under **Document comments** at the end of the page. Both support Markdown, replies, and resolving or reopening a discussion. Type `/` for blocks, use `@` to mention a collaborator, or open source mode. Enter adds a line. Ctrl/Cmd+Enter posts. Writers can attach images and files from the reply box. [File access](docs/rbac.md#files) follows the owning document, including files in unpublished drafts.
- **[Document mentions](docs/rbac.md#document-mentions)** — Type `@` in the editor, Markdown source or a comment to find collaborators by name or handle. Use ↑/↓ to navigate, Enter or Tab to insert, and Escape to dismiss. Posting a comment or reply with a new mention notifies the person.
- **Version Control & Visual Diff:** Automatic and named milestone snapshots, arbitrary version-A vs version-B line diffs, Markdown preview of historical snapshots, and non-destructive one-click version restore.
- **Granular Sharing & Organization:** Share a page or a subtree with explicit branch exclusions. Invite by email, create a revocable viewer/reviewer/commenter/editor link with an optional password and expiry, or publish current content and files for anonymous readers.
- **Authentication, Impersonation & Audit Log:** Local scrypt-hashed password login (with split per-user & per-IP rate limits), OIDC/SSO PKCE authentication (plus a local mock OIDC IdP for dev), 7-day idle / 30-day absolute HttpOnly sessions with CSRF protection, checksummed Personal Access Tokens (`flpat_`), auditable Admin Impersonation, and a cursor-paginated security Audit Log (`/admin/audit`).
- **Principled 4-Scope RBAC:** Composable capability evaluator across `global`, `organization` (`self` / `descendants` / `ancestors` reach), `space`, and `document` (`self` / `children` / `descendants` / `subtree`) scopes, with `ownerIsPrincipal` and `managerIsPrincipal` conditions plus an interactive Policy Explainer.
- **Hybrid Lexical + Cross-Language Semantic Search:** Meilisearch full-text search with RBAC-compiled filter predicates, heading-aware multi-chunk multilingual dense embeddings (`bge-m3-int8` ONNX embedder or any OpenAI-compatible `/v1/embeddings` endpoint), PostgreSQL live-hydration defense-in-depth, and automatic PostgreSQL lexical fallback when Meilisearch is absent.
- **Browser-Direct Ask AI, Inline Copilot & MCP Server:** Zero-proxy browser-direct `@kevinwang15/byok-ai` assistant with per-user saved credentials (`/api/ai/keys`), live model probing, workspace search/read/edit tools, inline selection copilot outputting directly to Tracked Suggestions, and an authenticated stateless Streamable HTTP MCP endpoint (`/mcp`).
- **Plugins:** ZIP packages installed per browser that change routes, the app frame, the editor, document panels, search, Ask AI and notifications through middleware hooks. See [Plugins](docs/help/plugins/index.md) and the Windows 98, Linux Terminal and Quill examples in `examples/plugins/`, downloadable as ZIPs from Help's Example plugins page. Coding agents can build and test plugins on their own with a personal access token, `/llms.txt` and the `folio-plugin.mjs` script ([Developing plugins with AI agents](docs/help/plugins/agents.md)). Safe mode: `/plugins?safeMode=1`.

## Desktop app

Folio for Windows and macOS, in [`desktop/`](desktop/README.md): the person's Folio server in a window of its own (Electron), and a native part (Rust + gpui) in the notification area or menu bar with a global-shortcut search box, Ask AI over a read-only access token, OS notifications and `folio:` links. The site draws the window's title bar and its Settings → Desktop app page, and `npm run desktop:export` writes the paths and Ask AI words the app reads from `shared/`. Help's [Desktop app](docs/help/desktop.md) page is for the people using it; [desktop/README.md](desktop/README.md) covers building, signing and releasing it.

## Interface language

Choose **Settings → Preferences → Language** to use English, 简体中文
(Simplified Chinese) or 日本語 (Japanese). **Browser language** follows the
first supported language in the browser list. Chinese variants use Simplified
Chinese. The fallback is English.

A selection on the sign-in, sign-up or anonymous reader page stays in that
browser. An explicit account preference takes priority across devices. The
verification email uses the language of the sign-up form. Changing the
interface leaves document content, space names and comments as written.

See [Localization](docs/i18n.md) for the message format and checks.

## Inserting and moving blocks

In the main document, hover over a block in Edit mode to reveal its handles.
Select **+** for the same commands as `/`. The command inserts below the
block or uses the current empty line.
Drag the six-dot grip to the blue line to move a whole paragraph, list, table
or other top-level block. Hold near the viewport edge to scroll. Escape
cancels a drag or dismisses the menu. For keyboard access, press Alt+F10,
then Tab to the grip and use ↑ or ↓. The controls stay hidden in Suggest,
View, Markdown source and comments.

## Finding documents and reviewing access

**Home** lists documents across spaces. Switch between **Recent**, **Owned by me**,
**Shared with me** and **Favorites** without losing your search. Each count
includes every matching page, even when the list spans multiple screens.
Use **New Doc** in the header, or open its menu to start from a template,
import Markdown or create a space. Trash and Permissions have their own
pages in the sidebar.

Search by title, owner, space or visible parent page. Use the star to save a
document to Favorites. The list and grid buttons remember your choice in
this browser.

Use the **…** menu on a document in Home, a list, a space, the sidebar or
the editor. You can also right-click a document row. Arrow keys select
an action, Enter runs it and Escape goes back or closes the menu. Right
opens a submenu and Left returns to its parent. **Copy document link**
copies the normal document URL and keeps existing permissions. Use
**Sharing and permissions** to invite people or create a share link. In the
editor, use **Share** in the header.

**Pin to sidebar** keeps a personal shortcut on your account, separate
from Favorites and the space's shared ordering. Removing the pin leaves
the document where it was.

In the editor, open **…** for additional document tools.

- **Present** turns top-level H1 and H2 headings and horizontal rules into
  slide breaks. Use Left and Right to navigate. The presentation stays on
  the snapshot you opened. **Print** includes the page body and cover,
  leaving out the editor and discussions.
- **Download as** offers the saved Markdown or HTML. **Translate document**
  sends the current Markdown to your configured AI provider only after you
  choose a language and click Translate. Copy or download the result.
- **Save as version** names a synced revision. Open **Version history** to
  compare revisions or restore a version if your role allows it.
- **Document info** shows location, ownership, dates and text counts.
  **People mentioned** counts mentions in the body and discussions.
  **Past comments** takes you to resolved threads in either location.
- **More** holds secondary actions such as rename, duplicate, Markdown
  source and cover changes. Available actions depend on your access.

**Move to…** moves a whole branch. Choose a space, then select its top
level or search for a parent page or folder. Folio asks for confirmation
when a move could widen access to pages and their attachments. You can
cancel or choose another destination. Moving to Trash also includes subpages.

Open **Permissions** to review the pages you manage. The filters can overlap.
For example, a page can inherit workspace access and have a public link.
**Manage access** opens the same sharing controls as the editor. Select
pages to remove their direct publications and share links in bulk. Review
the confirmation for effects on subpages. See the
[access rules](docs/rbac.md#drive-and-permissions) for details.

## Administration

Select your name at the bottom of the sidebar for Settings, Plugins,
keyboard shortcuts and Sign out.

**Admin** in the sidebar opens one area for Users, Groups, Organizations,
Roles, Role bindings, the Policy explainer, the Audit log and the Search
index. Each section appears only for people who can manage it: a group
manager sees Groups alone, and members without admin roles see no Admin
link. Links take the form `/admin/<section>`.

## How collaborative saves work

A document has one live Yjs room per editing epoch. Run one Folio server instance. Independent in-memory hubs do not exchange updates. Anyone with `doc.read` can read the committed Markdown. Joining the live editor also requires `doc.review`, and changing the body requires `doc.write`. Reviewers and commenters retain their existing restrictions.

- The server loads the persisted Yjs state or seeds a new room from Markdown. Editors wait for initial sync. If the first connection fails, Folio shows the last saved document read-only while reconnecting.
- After initial sync, edits merge in Yjs. Keep the tab on the document until it reconnects and says **Saved**. Offline changes live in memory. Leaving the document before syncing can lose them.
- The server captures the binary state and its Markora Markdown projection together. It locks the document, checks its epoch, and commits the state, content, word count and any automatic version in one transaction. The index refresh follows commit. Unaccepted suggestions stay out of canonical Markdown. Comment updates alone do not rewrite the body.
- [Comments](docs/rbac.md#comment-permissions) are saved separately from the document Markdown as individual HTTP operations. After commit, the room signals reviewers to refresh the discussion. A failed submission keeps the local draft for retry while the panel remains open.
- WebSocket binary frames carry Yjs and presence. An editor sends a text `checkpoint:<id>` after its updates. The server replies with a JSON `saved` event for that ID only after a commit covering the checkpoint. On failure it sends `save-error` and retries. A reconnect resends pending changes and requests a new acknowledgement.
- Renames use a separate metadata PATCH and propagate to peers. Named versions capture committed state. Restoring a version or replacing the whole document through REST or MCP starts a new epoch and disconnects the old room. The editor sends no HTTP body snapshots.

When adding a persisted editor extension, register its schema and Markdown contributions in both `frontend/editor/FolioEditor.tsx` and `backend/markdown.ts`. Keep browser behavior separate, as in `shared/attachmentSchema.ts`. Run `npm run check` and verify a round trip with `tests/room-markdown.test.ts`.

## Drag and drop

Drop files to review their names, sizes and destination. Remove individual
files from a batch, choose **Upload** or **Import** to proceed, or press
Escape to discard the selection. Folio sends no dropped files before you
confirm.

- Drop up to ten Markdown or text files on Home or a writable space to
  import one page per file. Drop them on a sidebar page to create subpages.
- In the visual editor, use Edit mode and drop up to ten files where you
  want images or links inserted. Images can be up to 10 MB each and other
  files up to 50 MB each. Writers can also drop files into the visual
  field of a comment or reply. Review the destination before confirming.
- Use the Attachments panel for a single file up to 500 MB without adding
  it to the text. The 10 MB image limit still applies. To set a cover, drop
  an image in the cover dialog.

## Quick Start (Development)

### Prerequisites
- **Node.js 26+** (`npm 11+`)
- **Docker** (for PostgreSQL 18 and Meilisearch v1.37)

### 1. Install Dependencies & Start Services

```bash
npm ci
cp .env.example .env
npm run services
npm run db:seed
```

### 2. Run Dev Servers (API + Vite Client + Mock OIDC IdP + Mock AI Gateway)

```bash
npm run dev
```

- **Web App:** `http://127.0.0.1:5173`
- **API & WebSocket Server:** `http://127.0.0.1:3000`
- **Mock OIDC IdP:** `http://127.0.0.1:3010`
- **Mock AI Gateway:** `http://127.0.0.1:3011` (a scripted model and MCP tools; connect Ask AI to it with any key)

### Demo Accounts (Seeded)

| Username | Password | Role |
| --- | --- | --- |
| `ada` | `Password123!` | Full Administrator (can impersonate users, inspect Audit Log & manage RBAC) |
| `linus` | `Password123!` | Engineering Editor & Group Manager |
| `mei` | `Password123!` | Product Editor & Engineering Commenter |
| `sam` | `Password123!` | Standard Member |

## Production image

After the checks pass on `main`, CI publishes `ghcr.io/kevinwang15/folio` with
the full Git commit SHA and updates `latest` for the current branch tip.
Run CI manually on `main` to rebuild. For a local build, use
`docker build --build-arg APP_COMMIT="$(git rev-parse HEAD)" -t folio .`.

Run one replica behind HTTPS on port 3000. Set `DATABASE_URL` to a PostgreSQL 18
database and `SITE_URL` to the public HTTPS origin. Set `TRUST_PROXY` only for
trusted proxy addresses, and list any other browser origins that send changes in
`APP_ORIGINS`. Mount persistent storage writable by UID 1000 at
`/data/attachments`, or keep attachments in an S3-compatible bucket with the
`ATTACHMENTS_S3_*` settings in `.env.example`. Set `MEILI_URL` and
`MEILI_API_KEY` to enable Meilisearch.
Start with an empty PostgreSQL database. Folio applies the schema
files in `backend/migrations` and synchronizes built-in roles on startup.
A database with unrecognized migration records is rejected. Use `/health` for liveness and
`/api/health/ready` for database readiness.

For local authentication, leave OIDC unset. Inside the running container, use
`node dist/server/admin.js password <username> <password>`, then
`node dist/server/admin.js grant <username>` to provision the first administrator.
Use a unique password and keep the development seed out of production.

## Public sign-up and email verification

Self-service registration is off by default. To enable it, set
`FOLIO_SIGNUP_ENABLED=true`, the public HTTPS origin in `SITE_URL`, a verified
sender in `FOLIO_EMAIL_FROM`, and one mail provider. When OIDC is configured,
the callback origin determines the public site. Set `BASE_PATH` separately.
Mail is configured on its own: with a sender and a provider set, Folio also
emails document invitations, whether or not public sign-up is on.

- For `FOLIO_EMAIL=engagelab`, provide `ENGAGE_LAB_USERNAME` and
  `ENGAGE_LAB_API_KEY`. The server sends text and HTML over HTTPS.
- For `FOLIO_EMAIL=smtp`, set `FOLIO_SMTP_HOST` and optionally
  `FOLIO_SMTP_USERNAME` and `FOLIO_SMTP_PASSWORD` together. Use
  `FOLIO_SMTP_SECURITY=starttls` on port 587 or `tls` on 465.
  Override the port with `FOLIO_SMTP_PORT`. A local development inbox can
  use `none` without credentials.

Open `/signup` or select **Create an account** on the login page. A single-use
link lets the recipient choose a username and password and sign in directly.
The link expires after 24 hours. A new link supersedes the old one. The
PostgreSQL queue survives restarts and retries transient delivery failures.
Mail is limited to one request per minute and five per hour per address.
Requests for registered addresses receive the same acknowledgement.

Public accounts receive the `Personal` role and private **My Space**. They
can create and share their own documents. They receive no directory,
company Wiki, or organization permissions. Staff provisioning through the
administrator and OIDC paths grants root-level access as described in [RBAC](docs/rbac.md). A public username
cannot be claimed by OIDC. Users can sign in with their username or verified
email. Editing the email clears its verification and disables email login.

## Optional: Cross-Language Semantic Search Embedder

The optional embedder serves `bge-m3` (int8 ONNX, 1024 dimensions) on CPU. It reads the model from `.models/`, which git ignores:

```bash
mkdir -p .models
curl -fL -o .models/model_int8.onnx https://huggingface.co/Xenova/bge-m3/resolve/main/onnx/model_int8.onnx
curl -fL -o .models/tokenizer.json https://huggingface.co/Xenova/bge-m3/resolve/main/tokenizer.json
sha256sum .models/*
# a206e10e995aa2a833924bcd725ba5dd6c3425cd34bac3cf2b5677cd2a1c51d6  .models/model_int8.onnx
# 6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790  .models/tokenizer.json
docker compose --profile embeddings up -d
```

Where Hugging Face is slow, `https://modelscope.cn/models/Xenova/bge-m3/resolve/master/...` serves the same files. Then set in `.env` and restart the server, which reindexes with vectors:

```env
EMBEDDINGS_URL=http://127.0.0.1:8081/v1/embeddings
EMBEDDINGS_MODEL=bge-m3-int8
```

`npm run search:eval` measures search quality against the running embedder: it indexes a small English, Chinese and Japanese corpus into a throwaway database and index, runs same-language, cross-language and unrelated queries, and prints recall and noise for several values of `EMBEDDINGS_MIN_SIMILARITY`.

## Scripts

```bash
npm run check       # ESLint (--max-warnings 0) + TypeScript + client/server build + test suite
npm run lint        # ESLint
npm run typecheck   # TypeScript across client, backend, scripts, and tests
npm run build       # Production client (dist/client) and server (dist/server) bundles
npm test            # Node.js test runner (tests/**/*.test.ts)
npm start           # Run production bundle (node --enable-source-maps dist/server/server.js)
npm run desktop:export  # Write the site paths and Ask AI spec the desktop app reads (desktop/*/src/*.json)
```
