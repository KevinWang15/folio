---
title: API, MCP and access tokens
navTitle: API, MCP and tokens
section: API
order: 60
summary: Personal access tokens and their permissions, signing a headless browser in with a token, the MCP server and its tools, the REST endpoints and the error format.
---

# API, MCP and access tokens

Scripts, coding agents and other programs use Folio through its MCP server or its REST API, authenticated with a personal access token. Everything they do happens as the token's owner, limited by the token's permissions.

## Personal access tokens

Create a token in Settings → Access tokens (`/settings/tokens`). The secret starts with `flpat_` and is shown once. Send it as a Bearer header:

```bash
curl -H "Authorization: Bearer $FOLIO_TOKEN" "$FOLIO_SITE/api/session"
```

A token has a name, an optional description, an expiry (or none) and a permission per resource. Settings shows each resource by the name in the second column:

| Resource | In Settings | Covers |
| --- | --- | --- |
| `docs` | Pages | Pages: reading, creating, editing, moving, trash, templates, live collaboration. |
| `spaces` | Spaces | Spaces and their page trees. |
| `comments` | Comments | Comment threads and replies. |
| `versions` | Versions | Version history, diffs and restoring versions. |
| `shares` | Sharing | Who a page is shared with, and share links. |
| `attachments` | Files | Downloading, uploading and removing files and images on pages. |
| `ai` | AI | Ask AI settings and conversations. |
| `notifications` | Notifications | The notification list and its settings. |
| `favorites` | Favorites | Favorites and sidebar pins. |
| `settings` | Settings | Your preferences. |
| `access` | Access control | Users, groups, roles, organizations, bindings and the audit log. |

Each permission is *None*, *Read* or *Write*, and *Write* includes *Read*. A request is allowed when the token has the permission for what it touches **and** the token's owner may do it under Folio's access control ([Sharing and access](../sharing.md)). A token never grants more than its owner has.

### What a token can't do

Whatever its permissions, a token can't:

- list, create, change, regenerate or revoke tokens, so it can't make itself or another token more powerful;
- change the password or impersonate someone;
- read or change saved AI keys, so Ask AI and plugins' `ctx.ai` can't run with a token;
- list the pages you manage on the Permissions page, publish pages, or send, cancel or accept invitations.

Those answer **403 `sessionRequired`**. Do them in Folio yourself, signed in.

Regenerating a token replaces its secret; revoking it deletes it. Either way, programs using it stop at once.

Folio's [desktop app](../desktop.md) makes a token of its own when you sign in to it, named **Folio for Windows (*computer name*)** or **Folio for Mac (*computer name*)**. It can only read, and the app renews it before it expires. Revoking it signs the app out on that computer.

## Signing a browser in with a token

A headless browser driven by a script can't sign in through a form or single sign-on. Instead, the script posts the token once:

```js
const response = await context.request.post(`${site}/api/session/token`, {
  headers: { authorization: `Bearer ${token}` },
})
```

Folio answers with the session (who you are, and the token's permissions) and sets the browser's session cookie. From then on the browser is Folio as you see it, including live collaboration on pages, with these limits:

- It has only the token's permissions. Folio's pages still load; parts that need a missing permission fail with **403 `missingPermission`**.
- It can't do [what a token can't do](#what-a-token-cant-do).
- It ends when the token expires, is regenerated or is revoked, or after 30 days.

The token itself stays with the script: the page's JavaScript never sees it, and it is never sent anywhere but Folio. [Developing plugins with AI agents](../plugins/agents.md) uses this to test plugins.

## MCP server

`POST /mcp` speaks the Model Context Protocol over Streamable HTTP. Point an MCP client at `$FOLIO_SITE/mcp` with the header `Authorization: Bearer flpat_…`. Settings → Access tokens shows ready-made configurations for common clients.

| Tool | Does | Needs |
| --- | --- | --- |
| `whoami` | Who the token belongs to. | |
| `search_documents` | Keyword and semantic search over pages. | `docs` read |
| `list_documents`, `list_spaces`, `get_space_tree` | Browse spaces and pages. | `docs` or `spaces` read |
| `read_document` | A page's Markdown, or one section of it. | `docs` read |
| `create_space` | A new space. | `spaces` write |
| `create_document`, `update_document`, `patch_document`, `move_document`, `trash_document` | Change pages. `patch_document` replaces exact text, so edits stay small. | `docs` write |
| `list_document_versions`, `get_document_version`, `diff_document_versions` | Version history. | `versions` read |
| `list_document_comments`, `add_document_comment`, `reply_to_comment`, `resolve_comment` | Comments. | `comments` read or write |

## REST API

Requests and responses are JSON. A request that changes something and carries a Bearer token needs no other header; a browser session also needs a same-site `Origin`.

- Session: `GET /api/session`, `POST /api/session/password`, `POST /api/session/token`, `DELETE /api/session`
- Spaces: `GET /api/spaces`, `GET /api/spaces/personal`, `GET /api/spaces/:id/tree`, `POST /api/spaces`
- Pages: `GET /api/docs?view=recent|favorites|shared|trash`, `GET /api/docs/:id`, `POST /api/docs`, `PUT /api/docs/:id/content`, `PATCH /api/docs/:id`, `POST /api/docs/:id/move`, `DELETE /api/docs/:id`
- Versions: `GET /api/docs/:id/versions`, `GET /api/docs/:id/versions/:versionId`, `GET /api/docs/:id/versions/diff`, `POST /api/docs/:id/versions/:versionId/restore`
- Comments: `GET /api/docs/:id/comments`, `POST /api/docs/:id/comments`, `POST /api/docs/:id/comments/:threadId/replies`, `PATCH` or `DELETE /api/docs/:id/comments/:threadId`, `PATCH` or `DELETE /api/docs/:id/comments/:threadId/messages/:messageId`
- Sharing: `POST /api/docs/:id/shares` creates a link. Never repeat a link's secret in logs or output.
- Files: `POST /api/attachments`; a file is readable by whoever can read the page that holds it.
- Search: `GET /api/search?q=…&type=document|space|comment|org&limit=24`
- Notifications: `GET /api/notifications`
- Access and audit: `GET /api/org`, `GET /api/access/users`, `GET /api/access/roles`, `GET /api/access/groups`, `GET /api/access/bindings`, `GET /api/access/explain`, `GET /api/audit`

Lists take `limit` as a whole number: pages up to 80 (80 by default), search up to 50 (24), notifications up to 100 (50) and the audit log up to 100 (50). A `limit` outside its range, or any parameter an endpoint doesn't take, is refused with `invalidInput` and an `error` that says what's wrong; Folio never quietly changes a value you sent.

Reading a page needs `doc.read` on it. Its history, comments and live collaboration also need `doc.review`. [Sharing and access](../sharing.md) explains where those come from.

## Errors

An error has a status code and a JSON body:

```json
{ "code": "missingPermission", "error": "Access token is missing the docs:write scope.", "detail": "docs:write" }
```

`code` is stable; `error` is a message for people. The codes a program most often needs:

| Status | `code` | Means |
| --- | --- | --- |
| 401 | `signInRequired` | No session or token. |
| 401 | `tokenInvalid`, `tokenExpired` | The token is wrong, revoked or expired. |
| 403 | `missingPermission` | The token lacks the permission in `detail`, for example `docs:write`. |
| 403 | `missingCapability`, `forbidden` | The owner's access doesn't allow it. |
| 403 | `sessionRequired` | Only a person's own session can do this, such as managing tokens. |
| 404 | `documentNotFound`, `spaceNotFound`, `notFound` | It doesn't exist, or you can't see it. |
| 409 | `conflict`, `duplicateName` | It clashes with something that exists. |
| 400 | `invalidInput` | The request doesn't match what the endpoint accepts; `error` says what. |
| 429 | `tooManySignInAttempts` | Too many failed sign-ins; wait and retry. |
