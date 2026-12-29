-- Organization tree. Exactly one root; sibling names are unique case-insensitively.

CREATE TABLE org_nodes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id  uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  name       text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX org_nodes_root_key ON org_nodes ((true)) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX org_nodes_parent_id_name_key ON org_nodes (parent_id, lower(name)) WHERE parent_id IS NOT NULL;

INSERT INTO org_nodes (parent_id, name) VALUES (NULL, 'Company');

CREATE FUNCTION org_root() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM org_nodes WHERE parent_id IS NULL LIMIT 1
$$;

-- Uploaded files and avatars; avatars belong to no document. Users and groups point at their
-- avatars, and documents point at users, so the document foreign key is added after `documents`.

CREATE TABLE attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid,
  kind        text NOT NULL CHECK (kind IN ('image', 'video', 'file', 'avatar')),
  CONSTRAINT attachment_target CHECK ((kind = 'avatar') = (document_id IS NULL)),
  filename    text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes >= 0),
  storage_key text NOT NULL UNIQUE,
  sha256      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX attachments_document_id_idx ON attachments (document_id);

-- Users sign in with OIDC SSO or a local scrypt password. Emails are stored trimmed and
-- compared with lower(email).

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(trim(name)) > 0),
  username          text NOT NULL CHECK (length(trim(username)) > 0),
  email             text,
  given_name        text CHECK (given_name IS NULL OR length(trim(given_name)) > 0),
  avatar_id         uuid REFERENCES attachments (id) ON DELETE SET NULL,
  org_node_id       uuid NOT NULL DEFAULT org_root() REFERENCES org_nodes (id) ON DELETE RESTRICT,
  self_registered   boolean NOT NULL DEFAULT false,
  email_verified_at timestamptz,
  disabled_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz,
  last_active_at    timestamptz
);

CREATE INDEX users_org_node_id_idx ON users (org_node_id);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));
CREATE UNIQUE INDEX users_verified_email_key ON users (lower(email)) WHERE email_verified_at IS NOT NULL;
CREATE INDEX users_email_idx ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE user_identities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tenant_id         uuid NOT NULL,
  object_id         uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id)
);

CREATE INDEX user_identities_user_id_idx ON user_identities (user_id);

CREATE TABLE user_passwords (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  login_username    text NOT NULL CHECK (length(trim(login_username)) > 0),
  password_hash     text NOT NULL CHECK (length(password_hash) > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL,
  last_signed_in_at timestamptz
);

CREATE UNIQUE INDEX user_passwords_login_username_key ON user_passwords (lower(login_username));

CREATE TABLE personal_access_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  description  text NOT NULL CHECK (length(description) <= 300),
  prefix       text NOT NULL,
  secret_hash  bytea NOT NULL UNIQUE CHECK (length(secret_hash) = 32),
  permissions  jsonb NOT NULL,
  expires_at   timestamptz,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX personal_access_tokens_user_id_idx ON personal_access_tokens (user_id);
CREATE UNIQUE INDEX personal_access_tokens_user_id_name_key ON personal_access_tokens (user_id, lower(name));

-- Sliding browser sessions. `acting_as` is the impersonated user. A session made from a
-- personal access token (`token_id`) keeps that token's permissions and ends with it.
CREATE TABLE sessions (
  token_hash          bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  acting_as           uuid REFERENCES users (id) ON DELETE SET NULL,
  token_id            uuid REFERENCES personal_access_tokens (id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_token_id_idx ON sessions (token_id) WHERE token_id IS NOT NULL;

-- One durable delivery job and one active challenge per normalized address.
-- No account, password, role or session exists until the link is redeemed.
CREATE TABLE signup_requests (
  email           text PRIMARY KEY,
  locale          text NOT NULL CHECK (locale IN ('en', 'zh-CN', 'ja')),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  window_start    timestamptz NOT NULL DEFAULT now(),
  sends           integer NOT NULL DEFAULT 1,
  next_attempt_at timestamptz DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  token_hash      bytea UNIQUE,
  expires_at      timestamptz
);

CREATE INDEX signup_requests_next_attempt_at_idx ON signup_requests (next_attempt_at) WHERE next_attempt_at IS NOT NULL;

-- Roles, groups and role bindings (global, organization, space, document).

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(trim(name)) > 0 AND length(name) <= 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  system      boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL CHECK (jsonb_typeof(permissions) = 'array' AND jsonb_array_length(permissions) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(trim(name)) > 0 AND length(name) <= 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  avatar_id   uuid REFERENCES attachments (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE group_memberships (
  group_id   uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_memberships_user_id_idx ON group_memberships (user_id);

CREATE TABLE group_managers (
  group_id   uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_managers_user_id_idx ON group_managers (user_id);

-- Wiki spaces belong to an organization node; each user has one personal space.

CREATE TABLE spaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (length(trim(slug)) > 0 AND length(slug) <= 80),
  name        text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  icon        text NOT NULL DEFAULT 'book-open',
  kind        text NOT NULL CHECK (kind IN ('wiki', 'personal')),
  org_node_id uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  owner_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT spaces_kind_owner CHECK (
    (kind = 'personal' AND owner_id IS NOT NULL AND org_node_id IS NULL)
    OR (kind = 'wiki' AND org_node_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX spaces_personal_owner_key ON spaces (owner_id) WHERE kind = 'personal';
CREATE INDEX spaces_org_node_id_idx ON spaces (org_node_id);

CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id    uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES documents (id) ON DELETE SET NULL,
  sort_order  double precision NOT NULL,
  title       text NOT NULL CHECK (length(title) <= 240),
  icon        text,
  cover_url   text,
  doc_type    text NOT NULL CHECK (doc_type IN ('doc', 'folder')),
  markdown    text NOT NULL,
  yjs_state   bytea,
  yjs_epoch   integer NOT NULL DEFAULT 1,
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  word_count  integer NOT NULL,
  trashed_at  timestamptz,
  trashed_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_space_parent_idx ON documents (space_id, parent_id, sort_order);
CREATE INDEX documents_owner_id_idx ON documents (owner_id);
CREATE INDEX documents_updated_at_idx ON documents (updated_at DESC);
CREATE INDEX documents_trashed_idx ON documents (trashed_at DESC) WHERE trashed_at IS NOT NULL;

ALTER TABLE attachments ADD CONSTRAINT attachments_document_id_fkey
  FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE;

CREATE TABLE bindings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject        text NOT NULL CHECK (subject IN ('user', 'group', 'anyone')),
  user_id        uuid REFERENCES users (id) ON DELETE CASCADE,
  group_id       uuid REFERENCES groups (id) ON DELETE RESTRICT,
  role_id        uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  node_id        uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  reach          text CHECK (reach IN ('self', 'descendants', 'ancestors')),
  space_id       uuid REFERENCES spaces (id) ON DELETE CASCADE,
  document_id    uuid REFERENCES documents (id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  document_reach text NOT NULL DEFAULT 'self' CHECK (document_reach IN ('self', 'children', 'descendants', 'subtree')),
  excluded_ids   uuid[] NOT NULL DEFAULT '{}',
  CONSTRAINT document_reach_target CHECK (
    (document_id IS NOT NULL AND document_reach <> 'self')
    OR (document_reach = 'self' AND cardinality(excluded_ids) = 0)
  ),
  CONSTRAINT bindings_subject CHECK (
    (subject = 'user') = (user_id IS NOT NULL)
    AND (subject = 'group') = (group_id IS NOT NULL)
  ),
  CONSTRAINT bindings_one_place CHECK (num_nonnulls(node_id, space_id, document_id) <= 1),
  CONSTRAINT bindings_org_reach CHECK ((node_id IS NULL) = (reach IS NULL))
);

CREATE UNIQUE INDEX bindings_grant_key
  ON bindings (subject, user_id, group_id, role_id, node_id, reach, space_id, document_id, document_reach, excluded_ids)
  NULLS NOT DISTINCT;
CREATE INDEX bindings_user_id_idx ON bindings (user_id);
CREATE INDEX bindings_group_id_idx ON bindings (group_id);
CREATE INDEX bindings_node_id_idx ON bindings (node_id);
CREATE INDEX bindings_space_id_idx ON bindings (space_id);
CREATE INDEX bindings_document_id_idx ON bindings (document_id);

-- The pages a document grant covers: `self`, its `children`, its `descendants`, or the
-- whole `subtree`, pruning excluded branches. Ordinary requests traverse only the
-- active tree; trash handling follows the original parent edges with `include_trash`.
CREATE FUNCTION document_scope_ids(root_id uuid, coverage text, excluded uuid[], include_trash boolean DEFAULT false)
RETURNS uuid[] LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE WHEN coverage = 'self' THEN ARRAY[root_id] ELSE ARRAY(
    WITH RECURSIVE pages(id, space_id) AS (
      SELECT id, space_id FROM documents
       WHERE id = root_id AND (include_trash OR trashed_at IS NULL)
      UNION
      SELECT d.id, d.space_id FROM documents d
        JOIN pages p ON d.parent_id = p.id AND d.space_id = p.space_id
       WHERE (include_trash OR d.trashed_at IS NULL) AND NOT (d.id = ANY(excluded))
         AND (coverage <> 'children' OR p.id = root_id)
    )
    SELECT id FROM pages WHERE coverage = 'subtree' OR id <> root_id
  ) END
$$;

-- Version history, comment threads, share links and invitations.

CREATE TABLE document_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  title          text NOT NULL,
  markdown       text NOT NULL,
  yjs_state      bytea,
  label          text CHECK (label IS NULL OR length(label) <= 120),
  description    text CHECK (description IS NULL OR length(description) <= 500),
  is_named       boolean NOT NULL DEFAULT false,
  change_summary text CHECK (change_summary IS NULL OR length(change_summary) <= 240),
  word_count     integer NOT NULL,
  created_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_number)
);

CREATE INDEX document_versions_newest_idx ON document_versions (document_id, version_number DESC);

CREATE TABLE document_comments (
  id          text PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  quote_text  text NOT NULL,
  anchor      jsonb,
  color       text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  resolved_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX document_comments_document_id_idx ON document_comments (document_id, status, updated_at DESC);

CREATE TABLE document_comment_messages (
  id          text PRIMARY KEY,
  thread_id   text NOT NULL REFERENCES document_comments (id) ON DELETE CASCADE,
  author_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  author_name text NOT NULL,
  body        text NOT NULL,
  mentions    text[] NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL
);

CREATE INDEX document_comment_messages_thread_id_idx ON document_comment_messages (thread_id, created_at ASC);

CREATE TABLE share_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  document_reach text NOT NULL CHECK (document_reach IN ('self', 'subtree')),
  excluded_ids   uuid[] NOT NULL CHECK (document_reach = 'subtree' OR cardinality(excluded_ids) = 0),
  token_hash     bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  token_preview  text NOT NULL,
  role           text NOT NULL CHECK (role IN ('viewer', 'reviewer', 'commenter', 'editor')),
  access_scope   text NOT NULL CHECK (access_scope IN ('anyone', 'signed_in')),
  password_hash  text,
  allow_export   boolean NOT NULL,
  expires_at     timestamptz,
  revoked_at     timestamptz,
  created_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX share_links_document_id_active_idx ON share_links (document_id) WHERE revoked_at IS NULL;

CREATE TABLE share_sessions (
  credential_hash bytea PRIMARY KEY CHECK (length(credential_hash) = 32),
  link_id         uuid NOT NULL REFERENCES share_links (id) ON DELETE CASCADE,
  expires_at      timestamptz NOT NULL
);

CREATE INDEX share_sessions_link_id_idx ON share_sessions (link_id);
CREATE INDEX share_sessions_expires_at_idx ON share_sessions (expires_at);

CREATE TABLE document_invitations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  email          text NOT NULL,
  token_hash     bytea NOT NULL UNIQUE,
  invited_by     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role           text NOT NULL CHECK (role IN ('viewer', 'reviewer', 'commenter', 'editor')),
  document_reach text NOT NULL CHECK (document_reach IN ('self', 'subtree')),
  excluded_ids   uuid[] NOT NULL CHECK (document_reach = 'subtree' OR cardinality(excluded_ids) = 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT now() + interval '7 days',
  closed_at      timestamptz,
  accepted_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  sent_at        timestamptz
);

CREATE UNIQUE INDEX document_invitations_pending_key ON document_invitations (document_id, email) WHERE closed_at IS NULL;
CREATE INDEX document_invitations_email_idx ON document_invitations (email, created_at);
CREATE INDEX document_invitations_invited_by_idx ON document_invitations (invited_by, created_at);

-- Personal workspace state: favorites, recent views, sidebar pins, settings, Ask AI.

CREATE TABLE user_favorites (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('doc', 'space')),
  target_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_kind, target_id)
);

CREATE INDEX user_favorites_user_recent_idx ON user_favorites (user_id, created_at DESC);

CREATE TABLE document_views (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  last_viewed_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, document_id)
);

CREATE INDEX document_views_user_recent_idx ON document_views (user_id, last_viewed_at DESC);

-- Personal shortcuts, independent of space ordering and favorites.
CREATE TABLE sidebar_pins (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, document_id)
);

CREATE INDEX sidebar_pins_document_id_idx ON sidebar_pins (document_id);

-- A NULL language means the user never chose one; the app follows the sign-in page.
CREATE TABLE user_settings (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  theme             text NOT NULL CHECK (theme IN ('system', 'light', 'dark')),
  language          text CHECK (language IN ('system', 'en', 'zh-CN', 'ja')),
  sidebar_collapsed boolean NOT NULL,
  editor_width      text NOT NULL CHECK (editor_width IN ('normal', 'wide')),
  updated_at        timestamptz NOT NULL
);

-- `updated_at_ms` is the browser's clock in epoch milliseconds, which orders a user's
-- conversations the way the browser saved them.
CREATE TABLE ask_conversations (
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id            text NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  title         text NOT NULL CHECK (char_length(title) <= 200),
  draft         text NOT NULL CHECK (char_length(draft) <= 20000),
  messages      jsonb NOT NULL CHECK (jsonb_typeof(messages) = 'array'),
  head_id       text,
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX ask_conversations_user_recent_idx ON ask_conversations (user_id, updated_at_ms DESC, id DESC);

CREATE TABLE user_ai_keys (
  user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  provider_id text NOT NULL CHECK (length(provider_id) <= 64),
  base_url    text NOT NULL CHECK (length(base_url) <= 500),
  api_key     text NOT NULL CHECK (length(api_key) <= 512),
  model       text NOT NULL CHECK (length(trim(model)) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL
);

CREATE TABLE document_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id    uuid REFERENCES spaces (id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 160),
  description text NOT NULL CHECK (length(description) <= 400),
  category    text NOT NULL,
  icon        text NOT NULL,
  markdown    text NOT NULL,
  is_system   boolean NOT NULL,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Notifications and zero-data Web Push (RFC 8292 VAPID). Push relays only receive an
-- empty wake-up ping; browsers fetch the notification text from Folio with their session.

CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('mention', 'comment', 'reply', 'share')),
  actor_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  actor_name  text NOT NULL,
  document_id uuid REFERENCES documents (id) ON DELETE CASCADE,
  message     text NOT NULL,
  payload     jsonb NOT NULL,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notifications_user_recent_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_user_unread_idx ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;

-- The server's own VAPID key pair: one row.
CREATE TABLE web_push_vapid (
  id              smallint PRIMARY KEY CHECK (id = 1),
  public_key      text NOT NULL,
  private_key_pem text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE push_subscriptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint       text NOT NULL UNIQUE CHECK (length(endpoint) > 0 AND length(endpoint) <= 2048),
  user_agent     text NOT NULL CHECK (length(user_agent) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  last_pushed_at timestamptz
);

CREATE INDEX push_subscriptions_user_id_idx ON push_subscriptions (user_id);

-- Who did what. Never holds secrets.

CREATE TABLE audit_log (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type           text NOT NULL CHECK (actor_type IN ('user', 'anonymous')),
  actor_user_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  impersonator_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  action               text NOT NULL,
  target_type          text NOT NULL,
  target_id            text,
  before_state         jsonb,
  after_state          jsonb,
  ip                   text,
  user_agent           text,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_created_at_idx ON audit_log (created_at DESC, id DESC);
CREATE INDEX audit_log_action_idx ON audit_log (action, created_at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id, created_at DESC) WHERE target_id IS NOT NULL;
