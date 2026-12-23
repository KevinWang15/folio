-- 0001: Users, multi-method authentication (OIDC SSO + local scrypt passwords),
-- sliding sessions with admin impersonation, and personal access tokens.

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(trim(name)) > 0),
  username          text NOT NULL CHECK (length(trim(username)) > 0),
  email             text,
  given_name        text CHECK (given_name IS NULL OR length(trim(given_name)) > 0),
  avatar_id         uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz,
  last_active_at    timestamptz
);

CREATE UNIQUE INDEX users_username_lower ON users (lower(username));

CREATE TABLE user_identities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider          text NOT NULL CHECK (provider IN ('oidc')),
  tenant_id         uuid NOT NULL,
  object_id         uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, tenant_id, object_id)
);

CREATE INDEX user_identities_user_id ON user_identities (user_id);

CREATE TABLE user_passwords (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  login_username    text NOT NULL CHECK (length(trim(login_username)) > 0),
  password_hash     text NOT NULL CHECK (length(password_hash) > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz
);

CREATE UNIQUE INDEX user_passwords_login_username_lower ON user_passwords (lower(login_username));

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  acting_as  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX sessions_user_id ON sessions (user_id);

CREATE TABLE personal_access_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  prefix       text NOT NULL,
  secret_hash  bytea NOT NULL UNIQUE CHECK (length(secret_hash) = 32),
  permissions  jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at   timestamptz,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pat_user_id ON personal_access_tokens (user_id);
