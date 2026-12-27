-- Workspace favorites, recent views, attachments, notifications, Ask AI history, settings, templates.

CREATE TABLE user_favorites (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('doc', 'space')),
  target_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_kind, target_id)
);

CREATE INDEX user_favorites_user ON user_favorites (user_id, created_at DESC);

CREATE TABLE document_views (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  last_viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, document_id)
);

CREATE INDEX document_views_recent ON document_views (user_id, last_viewed_at DESC);

CREATE TABLE attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid REFERENCES documents (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('image', 'video', 'file', 'avatar')),
  CONSTRAINT attachment_target CHECK ((kind = 'avatar') = (document_id IS NULL)),
  filename    text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes >= 0),
  storage_key text NOT NULL UNIQUE,
  sha256      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users ADD CONSTRAINT users_avatar_id_fkey FOREIGN KEY (avatar_id) REFERENCES attachments (id) ON DELETE SET NULL;
ALTER TABLE groups ADD COLUMN avatar_id uuid REFERENCES attachments (id) ON DELETE SET NULL;
CREATE INDEX attachments_doc ON attachments (document_id);

CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('mention', 'comment', 'reply', 'share', 'suggestion', 'version')),
  actor_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  actor_name  text NOT NULL DEFAULT 'System',
  document_id uuid REFERENCES documents (id) ON DELETE CASCADE,
  message     text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notifications_user_unread ON notifications (user_id, created_at DESC);

CREATE TABLE ask_conversations (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id         text NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  title      text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
  draft      text NOT NULL DEFAULT '' CHECK (char_length(draft) <= 20000),
  messages   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(messages) = 'array'),
  head_id    text,
  updated_at bigint NOT NULL CHECK (updated_at >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX ask_conversations_user_recent ON ask_conversations (user_id, updated_at DESC, id DESC);

CREATE TABLE user_settings (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  theme             text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  language          text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'zh')),
  sidebar_collapsed boolean NOT NULL DEFAULT false,
  editor_width      text NOT NULL DEFAULT 'normal' CHECK (editor_width IN ('normal', 'wide')),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE document_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id    uuid REFERENCES spaces (id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 400),
  category    text NOT NULL DEFAULT 'General',
  icon        text NOT NULL DEFAULT 'file-text',
  markdown    text NOT NULL DEFAULT '',
  is_system   boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type           text NOT NULL CHECK (actor_type IN ('user', 'system', 'anonymous')),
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

CREATE INDEX audit_log_created_at ON audit_log (created_at DESC, id DESC);
CREATE INDEX audit_log_action ON audit_log (action, created_at DESC);

CREATE TABLE user_ai_keys (
  user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  provider_id text NOT NULL DEFAULT 'gateway' CHECK (length(provider_id) <= 64),
  base_url    text NOT NULL DEFAULT '' CHECK (length(base_url) <= 500),
  api_key     text NOT NULL CHECK (length(api_key) <= 512),
  model       text NOT NULL CHECK (length(trim(model)) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_target_idx
  ON audit_log (target_type, target_id, created_at DESC)
  WHERE target_id IS NOT NULL;

CREATE INDEX documents_trashed_idx
  ON documents (trashed_at DESC)
  WHERE trashed_at IS NOT NULL;

CREATE INDEX notifications_unread_idx
  ON notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;
