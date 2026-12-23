-- 0003: Document version history, persistent comment threads, and secure share links.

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
  word_count     integer NOT NULL DEFAULT 0,
  created_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_number)
);

CREATE INDEX document_versions_doc ON document_versions (document_id, version_number DESC);

CREATE TABLE document_comments (
  id          text PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  quote_text  text NOT NULL DEFAULT '',
  anchor      jsonb,
  color       text NOT NULL DEFAULT 'yellow',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  resolved_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX document_comments_doc ON document_comments (document_id, status, updated_at DESC);

CREATE TABLE document_comment_messages (
  id           text PRIMARY KEY,
  thread_id    text NOT NULL REFERENCES document_comments (id) ON DELETE CASCADE,
  author_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  author_name  text NOT NULL DEFAULT 'Anonymous',
  author_color text,
  body         text NOT NULL,
  mentions     text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX document_comment_messages_thread ON document_comment_messages (thread_id, created_at ASC);

CREATE TABLE share_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid REFERENCES documents (id) ON DELETE CASCADE,
  space_id      uuid REFERENCES spaces (id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  token_preview text NOT NULL,
  role          text NOT NULL CHECK (role IN ('viewer', 'commenter', 'editor')),
  access_scope  text NOT NULL CHECK (access_scope IN ('anyone', 'signed_in')),
  password_hash text,
  allow_export  boolean NOT NULL DEFAULT true,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  created_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_links_one_target CHECK (num_nonnulls(document_id, space_id) = 1)
);

CREATE INDEX share_links_doc ON share_links (document_id) WHERE revoked_at IS NULL;
CREATE INDEX share_links_space ON share_links (space_id) WHERE revoked_at IS NULL;
