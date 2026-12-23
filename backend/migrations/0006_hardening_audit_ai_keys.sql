-- 0006: Session absolute cap, PAT description/uniqueness, safe group deletion constraint,
-- transactional audit log, and per-user browser-direct AI connection keys.

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS absolute_expires_at timestamptz;
UPDATE sessions
   SET absolute_expires_at = created_at + interval '30 days'
 WHERE absolute_expires_at IS NULL;
ALTER TABLE sessions
  ALTER COLUMN absolute_expires_at SET DEFAULT (now() + interval '30 days'),
  ALTER COLUMN absolute_expires_at SET NOT NULL;

ALTER TABLE personal_access_tokens
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '' CHECK (length(description) <= 300);

CREATE UNIQUE INDEX IF NOT EXISTS pat_user_name_lower
  ON personal_access_tokens (user_id, lower(name));

-- Refuse silent cascade deletion of role bindings when deleting a group.
ALTER TABLE bindings DROP CONSTRAINT IF EXISTS bindings_group_id_fkey;
ALTER TABLE bindings
  ADD CONSTRAINT bindings_group_id_fkey
  FOREIGN KEY (group_id) REFERENCES groups (id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS audit_log (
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

CREATE INDEX IF NOT EXISTS audit_log_created_at ON audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log (action, created_at DESC);

CREATE TABLE IF NOT EXISTS user_ai_keys (
  user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  provider_id text NOT NULL DEFAULT 'gateway' CHECK (length(provider_id) <= 64),
  base_url    text NOT NULL DEFAULT '' CHECK (length(base_url) <= 500),
  api_key     text NOT NULL CHECK (length(api_key) <= 512),
  model       text CHECK (model IS NULL OR length(model) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
