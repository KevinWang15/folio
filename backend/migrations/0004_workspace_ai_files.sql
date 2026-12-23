-- 0004: Workspace favorites, recent views, attachments, notifications, Ask AI history, settings, templates.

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
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id uuid REFERENCES documents (id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('image', 'video', 'file', 'avatar')),
  filename    text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  integer NOT NULL CHECK (size_bytes >= 0),
  storage_key text NOT NULL UNIQUE,
  sha256      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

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
  id          text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id uuid REFERENCES documents (id) ON DELETE SET NULL,
  title       text NOT NULL DEFAULT 'New conversation',
  messages    jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ask_conversations_user ON ask_conversations (user_id, updated_at DESC);

CREATE TABLE user_settings (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  theme             text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  accent            text NOT NULL DEFAULT 'indigo',
  language          text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'zh')),
  sidebar_collapsed boolean NOT NULL DEFAULT false,
  editor_width      text NOT NULL DEFAULT 'normal' CHECK (editor_width IN ('normal', 'wide')),
  ai_config         jsonb,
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
