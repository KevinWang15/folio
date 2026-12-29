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

A token has a name, an optional description, an expiry (or none) and a permission per resource:

| Resource | Covers |
| --- | --- |
| `docs` | Pages: reading, creating, editing, moving, trash, templates, live collaboration. |
| `spaces` | Spaces and their page trees. |
| `comments` | Comment threads and replies. |
| `versions` | Version history, diffs and restoring versions. |
| `shares` | Share links and publishing. |
| `attachments` | Uploading files and images. |
| `ai` | Ask AI configuration and runs. |
| `notifications` | The notification list and its settings. |
| `favorites` | Favorites and sidebar pins. |
| `settings` | Your preferences. |
| `access` | Users, groups, roles, organizations, bindings and the audit log. |

Each permission is *No access*, *Read* or *Read and write*. A request is allowed when the token has the permission for what it touches **and** the token's owner may do it under Folio's access control ([Sharing and access](../sharing.md)). A token never grants more than its owner has.

What a token can't do, whatever its permissions: list, create, change, regenerate or revoke tokens, change the password, or impersonate someone. Those answer **403 `sessionRequired`**. Do them in Settings yourself.

Regenerating a token replaces its secret; revoking it deletes it. Either way, programs using it stop at once.

## Signing a browser in with a token

A headless browser driven by a script can't sign in through a form or single sign-on. Instead, the script posts the token once:

```js
const response = await context.request.post(`${site}/api/session/token`, {
  headers: { authorization: `Bearer ${token}` },
})
```

Folio answers with the session (who you are, and the token's permissions) and sets the browser's session cookie. From then on the browser is Folio as you see it, including live collaboration on pages, with these limits:

- It has only the token's permissions. Folio's pages still load; parts that need a missing permission fail with **403 `missingPermission`**.
- It can't manage tokens, like the token itself.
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
| 400 | `invalidInput` | The request doesn't match what the endpoint accepts; `detail` says what. |
| 429 | `tooManySignInAttempts` | Too many failed sign-ins; wait and retry. |
