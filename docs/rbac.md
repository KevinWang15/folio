---
title: Access control
summary: How Folio decides who may read, comment on, change and share pages: roles, bindings, scopes, inheritance, share links and how tokens fit in.
section: API
order: 11
---

# Access control

## How a request gets permission

Folio uses role-based access control (RBAC). To decide whether someone can
read a document, the server asks whether **any one effective binding** covers
that document and grants `doc.read` with all its conditions satisfied.

1. Authenticate the session or personal access token. Anonymous requests have
   a principal with a null user ID. A personal access token also needs the
   corresponding API scope. A token scope alone grants no document access.
2. Load the principal's user, group and universal (`anyone`) bindings. A valid
   share credential can contribute another binding for the current request.
3. Look up the real resource and its location on the server. Pass these and
   any required condition context into the evaluator in
   [policy.ts](../backend/access/policy.ts).
4. Deny when no binding grants the capability. Grants are additive. Revoking
   one leaves independent grants intact. The owning user's permissions come
   from actual bindings, including the grants on their personal space.

A role is a set of permissions. Each permission identifies a capability and
zero or more typed conditions. For example, `ownerIsPrincipal` requires a
signed-in principal whose ID matches the resource owner. `managerIsPrincipal`
checks group management. Missing condition context fails closed. The
policy explainer shows conditional grants separately from its decision.
Managing one group gives no global group administration permission. The
[vocabulary](../shared/capabilities.ts) defines valid combinations.

| Capability scope | Examples | Where a binding can apply |
| --- | --- | --- |
| Global | Directory lookup, settings | Globally |
| Organization | Manage an org, create a wiki | Org node with organizational reach |
| Space | Browse a space, create pages | Space or organization |
| Document | Read, comment, suggest, write, share, manage grants | Document, space or organization |

A document grant alone does not grant browsing rights to its space. An
organization's reach is independent of the page hierarchy. Account creation
grants the global role `Personal` to self-service users or `Member` to staff.
Staff also get `OrgSpaceCreator`, `SpaceViewer` and `DocViewer` at the
organization root with `self` reach. Both profiles receive `SpaceAdmin` and
`DocManager` on their own private space. Opening My Space checks `space.read`.
Reading a space never creates one or restores a revoked permission.

Creating a page requires `doc.create` on the space and `doc.read` on the
resulting page. Pair `SpaceEditor` with a document role. An owner-conditioned
read grant can cover new pages without exposing other authors' work. A tree
grant can cover a new subpage even when creation at the space root is
unavailable. Creation, duplication and imports check the actual result
inside the transaction. A failed read rolls back the page and its version.

Document lists expose a parent ID only when the caller can read the live
parent. A readable parent can be outside the current list or page of results.

## Sharing contract

Each binding has one scope. For a document binding, choose a root, a reach
and optional branch exclusions. Suppose A has children B and C, and B has
a child D.

| Reach rooted at A | Pages covered |
| --- | --- |
| `self` (default) | A |
| `children` | B and C |
| `descendants` | B, C and D |
| `subtree` | A, B, C and D |

Use the parent's children to grant access to siblings. A branch exclusion
prunes that branch for **this grant only**. The root and any excluded
branches are stored once. Saving a page does not copy permissions onto it.
Creating or moving pages changes membership in the hierarchy. Moving a
branch out removes inherited rights while preserving its direct grants.
Check delegation authority across affected pages before expanding access.
A contributor who can edit one page must not be able to publish someone
else's pages by moving them.

The tree, drive and document detail endpoints expose a common set of
action capabilities. The UI uses these to choose controls. Every mutation
evaluates current grants again. Duplicate checks creation beside the page
using the visible parent, falling back to the space root when the parent
is hidden. Add subpage checks creation under the selected page.

A move requires write access on the source and read access on a selected
parent. For another space, `canReceiveDoc` reflects the destination's
`doc.create` requirement. Creating a new page also requires the caller
to be able to read that new page, so `canCreateDoc` can differ.
The server checks the full branch, the change in inherited audience and
the resulting read access in its move transaction. When a move would
expand access or cross spaces, the first request rolls back with HTTP 409
and `moveConfirmationRequired`. The UI requests explicit approval for the
chosen destination before resubmitting with `confirmAccessChange`.
Confirmation never substitutes for permission. Share sessions only apply
to supported document operations such as renaming and permitted exports.
Copying an ordinary document URL never copies a share credential.

| Operation | Source of authority |
| --- | --- |
| Grant access to a user or group | Persistent role binding |
| Invite by email | Pending invitation, then a user binding upon acceptance |
| Open a secret link | Temporary binding from the verified link |
| Publish for all readers | Document binding for `anyone` |
| Unpublish or revoke | Remove the corresponding grant or invalidate the credential |

A public URL identifies a root. A secret URL carries a credential. They
have different consequences if forwarded. The sharing service checks
expiration, revocation, password, login requirement and link export settings.
The role supplied by a link goes through the same evaluator as a stored
role. Opening a link never gives a permanent user grant. Invitations must
be accepted by the intended account and authority must be checked again at
acceptance. Personal accounts can invite by address without searching users.

## Using Share

- **People** sends a seven-day invitation through the configured sign-up
  mailer. Pending invitations grant no access. A verified account can
  accept in Home. An account without a verified address must also present
  the emailed proof. Opening the email only displays a review screen.
  Cancel a pending invitation or remove the resulting grant under People.
- **Share links** returns a secret URL under `/s/` once. A password and
  sign-in requirement are optional. Choose a role and whether to allow
  Markdown and HTML export. Revoking a link ends its sessions.
- **Publish** adds an `anyone` binding for `DocViewer`. The URL
  `/p/<root>` is a public identifier. Published documents can also appear
  in search and document APIs. Unpublishing removes this binding. If a
  parent is already published, change that grant at the parent.
- Each option starts with **This page only**. To share a tree, choose
  **This page and its subpages** and uncheck any branches to omit. For
  `children` or `descendants` without the root, use the Access screen.
  The shared reader navigates only the pages under the chosen grant.
  Direct recipients can find covered pages in **Shared with Me**.

### Read and review

`doc.read` covers the current page and its files. `doc.review` additionally
allows access to discussion, version history and the collaborative state
when the page is readable. Reading those resources requires both checks.

Invitations and links use the same role definitions as user and group grants.

| Role | Access |
| --- | --- |
| Viewer (`DocViewer`) | Read the saved page and its files |
| Reviewer (`DocReviewer`) | Viewer access plus discussion, version history and live updates |
| Commenter (`DocCommenter`) | Reviewer access plus comments and suggested edits |
| Editor (`DocEditor`) | Commenter access plus edits, file uploads and deletion, and version restoration |

Naming and restoring versions require a signed-in actor. Managing access,
deleting a page and creating links need their own capabilities. A custom
role grants only the listed permissions. Review actions check both
`doc.read` and `doc.review`, plus any required write capability.

The public reader renders saved Markdown without joining a live editor room.
Other explicit grants can still grant review or editing.

### Comment permissions

[commentPolicy](../backend/comments/policy.ts) uses the same document, reader
and RBAC evaluator as the rest of Folio. A thread belongs to one document.
A message belongs to one thread. Neither has its own role bindings.

A thread with a quoted passage appears in the inline comments panel. If
the passage disappears, the thread stays there as an unanchored discussion.
A thread created without a quote appears under **Document comments** below
the document. Only passage threads support anchors, color and highlight
overlap operations. Removing the last message of a document discussion
removes the empty thread. Both kinds share these permissions.

| Action | Required access |
| --- | --- |
| Read discussions or join the room | `doc.read` and `doc.review` |
| Start a thread, reply, resolve or reopen | Both read permissions plus `doc.comment` |
| Edit a message | Comment access and the signed-in author's user ID |
| Delete a message | Comment access and either authorship or moderator access |
| Recolor or delete a thread | Comment access and either thread ownership or moderator access |

Moderation requires `doc.write` or `doc.delete` in addition to comment access.
Moderators can remove a message but cannot rewrite someone else's words.
Resolving a thread closes replies, message changes and recoloring until it
reopens. Thread deletion removes all replies. Merging or replacing highlights
requires deletion rights on every affected thread. The server locks them,
checks for concurrent changes and preserves message authors during a merge.

Folio takes the author's ID and display name from the authenticated request.
Anonymous link holders can post with commenter access. A null ID never proves
authorship, even for two posts under the same link or display name.
A link can independently grant moderation through its document role.

All clients submit individual HTTP operations. The server checks the
document, thread and message together. It returns caller-specific controls
using the same policy as the write. After a commit, the room sends a
`comments-changed` event without bodies or permissions. Each reviewer
reloads their own authorized discussion on that event and on reconnect.
Only the editor fragment is writable through Yjs. PostgreSQL stores the
discussion and relative highlight endpoints. A text quote can locate a
passage again when a restore changes the document epoch.

### Document mentions

Signed-in collaborators with read and review access plus permission to
comment, suggest or edit can search `GET /api/docs/:id/mentions?q=…`.
The requester may use an active share session. Anonymous sessions cannot
search. The response contains up to eight other active users, identified
by ID, display name and handle. It contains no email or group fields.
The global directory still requires `people.read`.

A recipient must have independent `doc.read` and `doc.review` grants on
the document through a user or group binding. Public access and temporary
link sessions do not establish membership. Folio evaluates scope, subtree
exclusions and conditions for each candidate, then repeats the check
before delivering a comment notification. A mention never grants access.

The visual editor, source editor and comment fields use the same search.
Only usernames that round-trip as a Markdown `@handle` are suggested.
New mentions in posted comments, replies and comment edits notify the
recipient. The server parses Markdown and counts mention nodes, skipping
code blocks, file names and link destinations. Body mentions are inline references. Opening or saving a
document does not notify everyone already mentioned in the text.

### Enforcement

The sharing service validates the link credential, then projects its
permissions into a request-local binding. The evaluator in
[policy.ts](../backend/access/policy.ts) evaluates this binding together
with any independent grants. A successful email acceptance writes a
persistent role binding under the same transaction lock used by grant
changes. The database stores a digest of each secret and a shortened
preview for identifying a link.

A browser sends the link token and optional password in the body of
`POST /api/shares/resolve`. After validation, Folio issues a random HttpOnly
session cookie scoped to that link. The cookie expires after 12 hours or
when the link expires, whichever comes first. The browser selects the
cookie using the non-secret `shareRef` ID in HTTP and WebSocket requests.
The server checks the credential digest, expiry, revocation, login
requirement and current document coverage. A session stores no permissions.
Separate links can stay open at the same time without unlocking one another.

The SQL function `document_scope_ids` expands non-exact grants using the
indexed parent relationship. It stays within one space and skips excluded
branches. Normal requests skip trashed pages. A request uses these IDs for
capability checks and bulk visibility. A move that expands the audience
requires authority over the branch and explicit
`confirmAccessChange` on the move request. Deleted bindings invalidate
collaboration sessions that used them. Expired and revoked links cannot
authorize a new request.

### Drive and Permissions

Home tabs and Trash use the same drive queries. Recent includes
readable pages across spaces and sorts by last visit or, for an unvisited
page, last update. Owned by me narrows Recent to the caller's pages.
Shared with me requires a document grant to the user or their group,
including inherited document grants, and excludes their own pages.
Workspace membership alone is insufficient for Shared with me. Public
access alone does not put a page in Recent or Shared with me. Favorites
requires a saved star and current read access.

Sidebar pins are personal shortcuts stored in `sidebar_pins`. They use
`favorite.read` and `favorite.write` and are independent of stars and
the shared `documents.is_pinned` space ordering. Adding a pin requires
current document read access without a share session. Listing pins
rechecks visibility and excludes Trash and archived spaces. A user can
remove their own shortcut even after access is revoked. Tokens need both
`favorites:read` and `docs:read` to list titles, and `favorites:write`
to change pins.

The editor builds Past comments and People mentioned from the current
reviewer's document and authorized discussions. Neither makes a directory
query or grants anyone access. Share sessions omit personal shortcuts and
translation. The menu hides printing and downloads when the link disables
exports. The server checks the link separately for each export request.

On live drive views, `GET /api/docs?counts=home` returns all tab totals
and the selected page from one database snapshot. Totals apply the same
search across tabs before pagination. They overlap and do not inherit
the selected tab's owner filter. The Favorites count is omitted without
`favorite.read`. Personal access tokens requesting Home totals need both
`docs:read` and `favorites:read`.

List searches include the immediate parent title only when
the caller can read it. The access column summarizes the caller's effective
capabilities. Ownership is metadata and does not imply management rights.

The session-only `GET /api/permissions/documents` includes live pages with
`doc.read`, `doc-binding.read` and `doc-binding.write`. The report uses a
single database snapshot, the same role decoder, evaluator and document
scope expansion as other reads. It stores no separate visibility setting.
Its filters overlap. Private means there is no read grant beyond the owner
and no active share link. A pending invitation alone grants no access.
A group counts as an audience even if it has no current members.

Direct collaborators, workspace grants, ancestor grants, publications and
unexpired links are distinct sources. Workspace includes organization and
space grants. An inherited source can be opened from Permissions only when
it is itself manageable. The report never returns inherited subject names,
link tokens, passwords or invitation addresses.

Bulk restriction targets the exact direct publications and revocable links
shown at confirmation, including any subpages they cover. Link revocation
also requires `doc.share`. Each removal goes through the existing authorized
and audited endpoint. Partial failures refresh the report. Users and groups
keep their independent grants, and revoking a link on a child cannot remove
a grant on its parent.

### Trash

Trash uses the same current bindings, reach, exclusions and conditions,
including trashed nodes in the traversal. Listing, restoring and permanently
deleting pages require `doc.delete`. Revoking a manager's grant removes
that authority even after the manager trashed the page. Restore a parent
before its subpages to keep them under the same grants. Restore checks
that the caller can read the resulting page before committing. Trashed
pages and their files remain unavailable through live URLs and share links.
Permanent deletion checks the page is still trashed under the access lock.
A stale Trash listing cannot delete a page that has since been restored.

## Files

Every document attachment has exactly one owning document recorded in
`attachments.document_id`. For bytes, previews, metadata, video ranges and
downloads, check `doc.read` on that document before serving a response,
including a cached response. Upload and deletion require write access.
The files panel includes files that are absent from the current Markdown.
A share's export switch covers the Markdown and HTML export endpoints.

Comments and replies use the same Markdown file references as the page.
Posting requires `doc.comment` and review access. Uploads from a composer
require `doc.write` and belong to the open document as soon as they
complete. Discarding a draft or deleting a comment leaves the files in
the document's files panel. Anyone with `doc.read` can open them, even
if they lack access to the discussion. Stored Markdown contains canonical
file URLs. The client supplies the current share reference when displaying them.

If A owns a PDF and B links to it, a reader of B still needs access to A.
Pasting a URL, changing a cover or copying Markdown cannot grant access to
the underlying file. Removing the reference leaves the file in A. Deleting
the file breaks other references. Permanent deletion of A removes its
files. A downloaded copy cannot be recalled.

For a link visitor, media requests, including those in version previews,
use the same session and `shareRef` as the page. Copying the reference alone
gives no access. Avatars use separate profile and group endpoints. They have
no document and are visible according to directory, settings and group
permissions.

## Implementation and review checklist

- Resolve permissions for individual records and bulk visibility from the
  same effective bindings. See [load.ts](../backend/access/load.ts) and
  [visibility.ts](../backend/access/visibility.ts). Apply the same rules to
  search hydration, history, comments, AI tools, MCP and collaboration.
- Treat a role name in a UI as a label. Check the actual capability at
  request time. Keep share-specific restrictions attached to that link.
- Serialize access changes under the access transaction lock and recheck
  authority there. Revalidate active collaborators when access changes.
- Test with an owner, an unrelated signed-in user and an anonymous reader.
  Check direct URLs, the shared tree, search, attachment requests, overlapping
  grants, moves, trash, invitation acceptance and revocation.
